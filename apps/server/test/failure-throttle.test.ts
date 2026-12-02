import { describe, expect, it } from 'vitest'
import { FailureThrottle } from '../src/util/failure-throttle'

describe('FailureThrottle', () => {
  it('记录失败后在冷却期内跳过，冷却结束自动放行', () => {
    const throttle = new FailureThrottle(30 * 60_000)
    const now = 1_700_000_000_000

    expect(throttle.shouldSkip('p1:2026-12-02', now)).toBe(false)
    throttle.recordFailure('p1:2026-12-02', now)

    expect(throttle.shouldSkip('p1:2026-12-02', now + 60_000)).toBe(true)
    expect(throttle.shouldSkip('p1:2026-12-02', now + 29 * 60_000)).toBe(true)
    expect(throttle.shouldSkip('p1:2026-12-02', now + 30 * 60_000)).toBe(false)
  })

  it('不同键互不影响，成功后清记录', () => {
    const throttle = new FailureThrottle(60_000)
    const now = 1_700_000_000_000

    throttle.recordFailure('p1:day1', now)
    expect(throttle.shouldSkip('p2:day1', now)).toBe(false)

    throttle.clear('p1:day1')
    expect(throttle.shouldSkip('p1:day1', now)).toBe(false)
  })

  it('长期运行不会无限增长：过期键在写入时被清掉', () => {
    const throttle = new FailureThrottle(1000)
    const now = 1_700_000_000_000

    for (let index = 0; index < 600; index++) {
      throttle.recordFailure(`p${index}:day`, now)
    }
    // 全部早已过期，下一次写入触发 prune
    throttle.recordFailure('fresh:day', now + 10_000)

    expect(throttle.size).toBe(1)
    expect(throttle.shouldSkip('fresh:day', now + 10_000)).toBe(true)
  })
})
