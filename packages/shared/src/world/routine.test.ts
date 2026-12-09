import { describe, expect, it } from 'vitest'
import { isRoutineActive, pickRoutine, planDefaultRoutine, type RoutineWindow } from './routine'

const win = (patch: Partial<RoutineWindow> = {}): RoutineWindow => ({
  locationId: 'loc-a',
  weekdays: [0, 1, 2, 3, 4, 5, 6],
  startMinute: 0,
  endMinute: 1440,
  activity: '',
  activityKind: 'idle',
  priority: 0,
  ...patch,
})

describe('isRoutineActive', () => {
  it('端点左闭右开', () => {
    const w = win({ startMinute: 540, endMinute: 720 })
    expect(isRoutineActive(w, 1, 539)).toBe(false)
    expect(isRoutineActive(w, 1, 540)).toBe(true)
    expect(isRoutineActive(w, 1, 719)).toBe(true)
    expect(isRoutineActive(w, 1, 720)).toBe(false)
  })

  it('不在排定的星期就不生效', () => {
    const w = win({ weekdays: [1], startMinute: 0, endMinute: 1440 })
    expect(isRoutineActive(w, 2, 600)).toBe(false)
    expect(isRoutineActive(w, 1, 600)).toBe(true)
  })
})

describe('pickRoutine', () => {
  it('重叠时优先级高的赢', () => {
    const low = win({ locationId: 'low', priority: 0 })
    const high = win({ locationId: 'high', priority: 5 })
    expect(pickRoutine([low, high], 3, 600)?.locationId).toBe('high')
  })

  it('同优先级比窗口长度，长的赢', () => {
    const short = win({ locationId: 'short', startMinute: 600, endMinute: 660 })
    const long = win({ locationId: 'long', startMinute: 540, endMinute: 720 })
    expect(pickRoutine([short, long], 3, 620)?.locationId).toBe('long')
  })

  it('完全相同时用开始时间兜底，结果稳定', () => {
    const a = win({ locationId: 'a', startMinute: 600, endMinute: 660 })
    const b = win({ locationId: 'b', startMinute: 600, endMinute: 660 })
    expect(pickRoutine([a, b], 3, 610)?.locationId).toBe('a')
    expect(pickRoutine([b, a], 3, 610)?.locationId).toBe('b')
  })

  it('没有命中的窗口返回 null', () => {
    expect(pickRoutine([win({ startMinute: 600, endMinute: 660 })], 3, 100)).toBeNull()
    expect(pickRoutine([], 3, 600)).toBeNull()
  })
})

describe('planDefaultRoutine', () => {
  const spots = [
    { id: 'street', name: '中央大街' },
    { id: 'cafe', name: '河岸咖啡' },
    { id: 'store', name: '便利店' },
  ]

  it('每个时刻都有且只有一条生效，位置永远非空', () => {
    const windows = planDefaultRoutine({ actorId: 'actor-1', homeLocationId: 'home', spots })
    for (let minutes = 0; minutes < 1440; minutes += 15) {
      expect(pickRoutine(windows, 2, minutes)).not.toBeNull()
    }
    expect(windows.every((row) => row.locationId.length > 0)).toBe(true)
  })

  it('同一个角色多次生成结果一致', () => {
    const once = planDefaultRoutine({ actorId: 'actor-1', homeLocationId: 'home', spots })
    const twice = planDefaultRoutine({ actorId: 'actor-1', homeLocationId: 'home', spots })
    expect(once).toEqual(twice)
  })

  it('不同角色去的地方不一样', () => {
    const locationsOf = Array.from({ length: 12 }, (_, index) =>
      planDefaultRoutine({ actorId: `actor-${index}`, homeLocationId: 'home', spots })
        .map((row) => row.locationId)
        .join('|'),
    )
    expect(new Set(locationsOf).size).toBeGreaterThan(1)
  })

  it('没有公共地点时只留在家，但位置不为空', () => {
    const windows = planDefaultRoutine({ actorId: 'actor-1', homeLocationId: 'home', spots: [] })
    expect(windows.length).toBeGreaterThan(0)
    expect(windows.every((row) => row.locationId === 'home')).toBe(true)
  })

  it('窗口不跨夜，且都在当天内', () => {
    const windows = planDefaultRoutine({ actorId: 'actor-1', homeLocationId: 'home', spots })
    for (const row of windows) {
      expect(row.startMinute).toBeLessThan(row.endMinute)
      expect(row.endMinute).toBeLessThanOrEqual(1440)
    }
  })
})
