import { describe, expect, it } from 'vitest'
import { PROACTIVE_DEFAULTS, type ProactiveConfig } from '@nenochat/shared'
import { decideProactiveFire } from '../src/services/proactive-rules'

const NOW = Date.UTC(2026, 11, 2, 12, 0, 0)
const HOUR = 3_600_000

const config: ProactiveConfig = {
  enabled: true,
  triggerMode: 'idle',
  minIdleHours: 6,
  maxPerDay: 1,
}

function decide(patch: Partial<Parameters<typeof decideProactiveFire>[0]> = {}) {
  return decideProactiveFire({
    now: NOW,
    conversationCreatedAt: NOW - 100 * HOUR,
    lastUserMessageAt: NOW - 10 * HOUR,
    lastProactiveAt: null,
    lastRollAt: null,
    lastFailureAt: null,
    sentToday: 0,
    config,
    tzOffsetMinutes: 480,
    serverCanRun: true,
    ownerOnline: true,
    ...patch,
  })
}

describe('主动消息的失败退避', () => {
  it('刚失败过就跳过，不再每分钟重试', () => {
    const result = decide({ lastFailureAt: NOW - 60_000 })
    expect(result.fire).toBe(false)
    expect(result.reason).toBe('failure_backoff')
  })

  it('退避窗口结束后恢复判定', () => {
    const backoff = PROACTIVE_DEFAULTS.failureBackoffMinutes * 60_000
    expect(decide({ lastFailureAt: NOW - backoff + 60_000 }).reason).toBe('failure_backoff')
    expect(decide({ lastFailureAt: NOW - backoff }).reason).toBe('ok')
  })

  it('退避只挡失败，不影响正常发送', () => {
    expect(decide({ lastFailureAt: null }).reason).toBe('ok')
    expect(decide({ lastFailureAt: null, lastUserMessageAt: NOW - 60_000 }).reason).toBe(
      'not_idle_enough',
    )
  })
})
