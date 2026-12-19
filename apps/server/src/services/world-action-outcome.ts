import type { PurchaseResult } from './world-service'

export type WorldActionKind = 'move' | 'purchase' | 'work' | 'presence'
export interface WorldActionOutcome {
  kind: WorldActionKind
  /** ID 只用于轮内合并，同一个动作不重复播报。 */
  key: string
  status: 'confirmed' | 'unchanged' | 'rejected'
  text: string
  /** 数据库已在之前处理过这个 nonce，只把旧结果回给模型，不再发旁白。 */
  suggestion?: 'open_shops'
  replayed?: true
}

export function outcomeForTool(outcome: WorldActionOutcome): string {
  return outcome.status === 'rejected' ? `失败：${outcome.text}` : outcome.text
}

export function createWorldActionJournal(publish: (outcome: WorldActionOutcome) => Promise<void>) {
  const latest = new Map<string, WorldActionOutcome>()
  const identity = (kind: WorldActionKind, key: string) => JSON.stringify([kind, key])

  return {
    get(kind: WorldActionKind, key: string): WorldActionOutcome | undefined {
      return latest.get(identity(kind, key))
    },
    async record(raw: WorldActionOutcome): Promise<WorldActionOutcome> {
      const outcome = { ...raw, text: raw.text.replace(/[\r\n*]+/g, ' ').slice(0, 300) }
      const key = identity(outcome.kind, outcome.key)
      const previous = latest.get(key)
      // tool 在兜底之后查询同一位置会得到 no-op，不能覆盖这轮已经确认的结果。
      if (previous && (outcome.status === 'unchanged' ||
        (outcome.status === previous.status && outcome.text === previous.text))) return previous
      latest.set(key, outcome)
      try {
        if (!outcome.replayed) await publish(outcome)
      } catch {
        // 已经提交的操作不能变成失败；工具与本轮上下文仍有正确结果。
      }
      return outcome
    },
    hasRejected(kind: WorldActionKind): boolean {
      return [...latest.values()].some((outcome) => outcome.kind === kind && outcome.status === 'rejected')
    },
    prompt(): string {
      const facts = [...latest.values()].map((outcome) =>
        `- ${outcome.status === 'confirmed' ? '已确认' : outcome.status === 'rejected' ? '未完成' : '无变化'}：${outcome.text}`,
      )
      return facts.length ? ['【世界动作以服务端为准】', ...facts].join('\n') : ''
    },
  }
}

export type WorldActionJournal = ReturnType<typeof createWorldActionJournal>

export function moveOutcome(moved: { locationName: string; movedNames: string[] }): WorldActionOutcome {
  return {
    kind: 'move',
    key: moved.locationName,
    status: moved.movedNames.length ? 'confirmed' : 'unchanged',
    text: moved.movedNames.length > 1
      ? `你们一起到了${moved.locationName}`
      : moved.movedNames.length === 1
        ? `你到了${moved.locationName}`
        : `你已经在${moved.locationName}，位置没有变化`,
  }
}

export function purchaseOutcome(result: PurchaseResult, currency: string, key: string): WorldActionOutcome {
  if (!result.ok) {
    return {
      kind: 'purchase', key, status: 'rejected',
      ...(result.reason === 'closed' ? { suggestion: 'open_shops' as const } : {}),
      text: `这次没买成：${result.detail ?? '交易没有完成'}，没有扣款`,
    }
  }
  return {
    kind: 'purchase', key, status: result.replayed ? 'unchanged' : 'confirmed',
    ...(result.replayed ? { replayed: true as const } : {}),
    text: `你${result.businessName ? `在${result.businessName}` : ''}买下${result.productName}×${result.quantity}，付了 ${result.total} ${currency}，余额 ${result.balanceAfter}${result.replayed ? '（这笔之前已结算，没有重复扣款）' : ''}`,
  }
}
