import { worldClock, isOpenAt, renderOpenHours, type WorldClock } from './time'
import { clampNeed, NEED_THRESHOLD } from './needs'

/**
 * World Context：世界状态进提示词的那一块。
 * 只给 World 会话注入；没接 World 的会话一个字都不变。
 */

export interface WorldSelfState {
  actorName: string
  /** 当前地点；不在任何地点时为空 */
  locationName: string
  locationDesc?: string
  /** 正在进行的事，如「在吧台做咖啡」 */
  activity: string
  jobTitle?: string
  jobBusinessName?: string
  /** 当班中（由位置 + 排班推导，不由模型猜）；缺省视为不在班 */
  onShift?: boolean
  /** 当班已持续分钟 / 距离下班分钟，可为空 */
  shiftElapsedMinutes?: number
  shiftRemainMinutes?: number
  /** 今天要上的班，如「09:00-13:00 咖啡师（河岸咖啡）」，没班时为空 */
  todayShift?: string
  balance: number
  todayIncome: number
  /** 身上物品的一句话摘要，如「拿铁 ×2、矿泉水 ×1」 */
  inventorySummary?: string
  /**
   * 身体状态（0-100）。只有参与模拟的角色才有，用户不带这块。
   * 角色得先知道自己饿了，才可能在对话里提这件事。
   */
  needs?: { hunger: number; energy: number }
}

export interface WorldPresentActor {
  name: string
  /** 身份线：谁的店员 / 同事 / 朋友 */
  role: string
  doing?: string
}

export interface WorldPlaceState {
  name: string
  open: boolean
  hours: string
}

export interface WorldAroundState {
  presentActors: WorldPresentActor[]
  place?: WorldPlaceState
  /**
   * 当前店铺在卖什么、真实售价与余量。
   * 不注入这块，店员就只能凭印象报价——报价和实际扣款对不上，交易就没法信。
   */
  products?: Array<{ name: string; price: number; stock: number | null }>
  /** 最近的事件，按时间倒序，已经是客观描述 */
  recentEvents: string[]
  /**
   * 在这个地点听说的传闻（不是自己亲历的）。
   * 单独一栏是为了让模型分清「我看见的」和「别人说的」——混进事件里会被当成目击。
   */
  heard?: Array<{ text: string; from?: string }>
  /** 自己记得的事（actor 作用域记忆），越靠前越重要 */
  memories?: string[]
}

export interface WorldContextInput {
  clock: WorldClock
  self: WorldSelfState
  around?: WorldAroundState
  /** 货币单位，如「金币」；只用于渲染价目 */
  currency?: string
  budgetTokens: number
  /** 当前邀请等必须先于历史事件的状态 */
  priorityLines?: string[]
  priorityBudgetTokens?: number
}

export interface WorldContextRender {
  text: string
  /** 被预算裁掉的条目数，便于调试与测试断言 */
  dropped: number
}

/** 粗估 token：中文按字符数，英文按 4 字符 1 token 的折中值 */
function roughTokens(text: string): number {
  return Math.ceil(text.length / 2)
}

function shiftLine(self: WorldSelfState): string | null {
  if (!self.onShift) return null
  const parts: string[] = []
  if (self.shiftElapsedMinutes !== undefined) parts.push(`已当班 ${Math.floor(self.shiftElapsedMinutes)} 分钟`)
  if (self.shiftRemainMinutes !== undefined) parts.push(`还有 ${Math.floor(self.shiftRemainMinutes)} 分钟下班`)
  return parts.length > 0 ? parts.join('，') : '当班中'
}

function needLine(needs: { hunger: number; energy: number }): string {
  const fullness = Math.round(clampNeed(needs.hunger) / 10)
  const spirit = Math.round(clampNeed(needs.energy) / 10)
  const hints: string[] = []
  if (needs.hunger <= NEED_THRESHOLD.hungry) hints.push('该吃点东西')
  if (needs.energy <= NEED_THRESHOLD.sleepy) hints.push('该回去睡')
  return `你的身体：${fullness} 成饱，${spirit} 成精神${hints.length > 0 ? `（${hints.join('，')}）` : ''}`
}

function selfLines(self: WorldSelfState): string[] {
  const where = self.locationName
    ? `你在${self.locationName}${self.locationDesc ? `（${self.locationDesc}）` : ''}`
    : '你不在任何固定的地方'
  const lines = [`${where}，${self.activity || '没什么特别的事'}`]

  const job = self.jobTitle
    ? `你的工作：${self.jobBusinessName ? `${self.jobBusinessName}的` : ''}${self.jobTitle}`
    : null
  if (job) {
    const shift = shiftLine(self)
    lines.push(shift ? `${job}，${shift}` : job)
  }
  if (self.todayShift) lines.push(`今天的班次：${self.todayShift}`)

  lines.push(`钱包余额 ${self.balance}，今天收入 ${self.todayIncome}`)
  if (self.needs) lines.push(needLine(self.needs))
  if (self.inventorySummary) lines.push(`身上带着：${self.inventorySummary}`)
  return lines
}

function aroundLines(around: WorldAroundState, currency: string): string[] {
  const lines: string[] = []
  if (around.place) {
    lines.push(`${around.place.name}${around.place.open ? '正在营业' : '当前没有营业'}（${around.place.hours}）`)
  }
  if (around.products && around.products.length > 0) {
    const unit = currency ? ` ${currency}` : ''
    const items = around.products.map((product) => {
      const stock =
        product.stock === null ? '' : product.stock > 0 ? `，剩 ${product.stock}` : '，已售完'
      return `${product.name} ${product.price}${unit}${stock}`
    })
    lines.push(`店里的价目：${items.join('、')}`)
  }
  if (around.memories && around.memories.length > 0) {
    lines.push(`你记得：${around.memories.join('；')}`)
  }
  if (around.presentActors.length > 0) {
    const people = around.presentActors
      .map((actor) => `${actor.name}（${actor.role}${actor.doing ? `，${actor.doing}` : ''}）`)
      .join('、')
    lines.push(`在场的人：${people}`)
  }
  return lines
}

/**
 * 按 token 预算渲染世界状态块。
 * 裁剪顺序固定：先砍传闻、再砍远处事件、最后砍在场人物，绝不砍自身状态——
 * 角色连自己在哪、在干什么都不知道时，注入这块就没意义了。
 */
export function renderWorldContext(input: WorldContextInput): WorldContextRender {
  const base = [`【世界状态】${input.clock.label}`, ...selfLines(input.self), ...(input.priorityLines ?? [])]
  const effectiveBudget = Math.min(input.priorityBudgetTokens ?? input.budgetTokens, Math.max(input.budgetTokens, roughTokens(base.join('\n'))))
  let dropped = 0

  const budgetOf = (lines: string[]): number => roughTokens(lines.join('\n'))

  if (input.around) {
    const fixed = aroundLines(input.around, input.currency ?? '')
    const heard = [...(input.around.heard ?? [])]
    const events = [...input.around.recentEvents]

    const body = (): string[] => {
      const lines = [...fixed]
      // 事件按时间倒序，越靠前越新
      if (events.length > 0) lines.push(...events.map((event) => `· ${event}`))
      if (heard.length > 0) {
        lines.push('你听说的：')
        lines.push(
          ...heard.map((row) => `· 听说：${row.text}${row.from ? `（${row.from}说的）` : ''}`),
        )
      }
      return lines
    }

    // 传闻最不可靠，超预算先砍它，再从最旧的事件开始砍，留下的都是刚发生的
    while (heard.length > 0 && budgetOf([...base, ...body()]) > effectiveBudget) {
      heard.pop()
      dropped += 1
    }
    while (events.length > 0 && budgetOf([...base, ...body()]) > effectiveBudget) {
      events.pop()
      dropped += 1
    }

    let kept = body()

    // 事件砍完还超预算，就从在场人物里去掉最后几个（排在前面的更近）
    while (kept.length > 0 && budgetOf([...base, ...kept]) > effectiveBudget && input.around.presentActors.length > 0) {
      const trimmed = kept.map((line) => (line.startsWith('在场的人：') ? null : line)).filter((line): line is string => !!line)
      if (trimmed.length === kept.length) break
      kept = trimmed
      dropped += 1
    }

    base.push(...kept)
  }

  return { text: base.join('\n'), dropped }
}

export { worldClock, isOpenAt, renderOpenHours }
export type { WorldClock }
