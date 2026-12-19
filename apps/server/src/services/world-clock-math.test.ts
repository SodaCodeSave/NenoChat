import { describe, expect, it } from 'vitest'
import { nextWorldClockOccurrence } from './world-clock-math'

describe('NenoWorld 跳转钟点', () => {
  it('同一分钟不跳，也不清空秒数', () => {
    const now = Date.UTC(2026, 11, 19, 15, 50, 42, 123)
    expect(nextWorldClockOccurrence('Asia/Shanghai', now, '23:50')).toBe(now)
  })

  it('较晚选今天，较早选当地明天（跨年）', () => {
    const now = Date.UTC(2026, 11, 31, 15, 50)
    expect(nextWorldClockOccurrence('Asia/Shanghai', now, '23:59')).toBe(Date.UTC(2026, 11, 31, 15, 59))
    expect(nextWorldClockOccurrence('Asia/Shanghai', now, '00:00')).toBe(Date.UTC(2026, 11, 31, 16))
  })

  it('选中夏令时跳过的钟点时，落在后一个有效分钟', () => {
    const now = Date.UTC(2026, 2, 8, 6, 50)
    expect(nextWorldClockOccurrence('America/New_York', now, '02:30')).toBe(Date.UTC(2026, 2, 8, 7))
    expect(nextWorldClockOccurrence('America/New_York', now, '03:25')).toBe(Date.UTC(2026, 2, 8, 7, 25))
  })

  it('支持非整小时的夏令时跳变', () => {
    const now = Date.UTC(2026, 9, 3, 15, 20)
    expect(nextWorldClockOccurrence('Australia/Lord_Howe', now, '02:10')).toBe(Date.UTC(2026, 9, 3, 15, 30))
  })

  it('回拨重复时取第一个未来匹配，较早的钟点仍指明天', () => {
    const zone = 'America/New_York'
    expect(nextWorldClockOccurrence(zone, Date.UTC(2026, 10, 1, 4, 45), '01:30')).toBe(Date.UTC(2026, 10, 1, 5, 30))
    expect(nextWorldClockOccurrence(zone, Date.UTC(2026, 10, 1, 6, 15), '01:30')).toBe(Date.UTC(2026, 10, 1, 6, 30))
    expect(nextWorldClockOccurrence(zone, Date.UTC(2026, 10, 1, 5, 45), '01:30')).toBe(Date.UTC(2026, 10, 2, 6, 30))
  })

  it('整个当地日期被跳过时，落在下一有效分钟', () => {
    const now = Date.UTC(2011, 11, 30, 1)
    expect(nextWorldClockOccurrence('Pacific/Apia', now, '14:00')).toBe(Date.UTC(2011, 11, 30, 10))
  })

  it('拒绝无效时间，未知时区沿用世界时钟的 UTC 回退', () => {
    expect(() => nextWorldClockOccurrence('UTC', Date.now(), '24:00')).toThrow(RangeError)
    expect(() => nextWorldClockOccurrence('UTC', Infinity, '12:00')).toThrow(RangeError)
    expect(nextWorldClockOccurrence('Invalid/TimeZone', Date.UTC(2026, 0, 1), '01:00')).toBe(Date.UTC(2026, 0, 1, 1))
  })
})
