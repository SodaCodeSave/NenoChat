import { describe, expect, it } from 'vitest'
import {
  advanceNeed,
  clampNeed,
  decideNeedAction,
  describeNeed,
  initialNeedState,
  NEED_RATE,
  NEED_THRESHOLD,
  pickMealProduct,
  tickNeeds,
} from './needs'

const MINUTE = 60_000

describe('advanceNeed', () => {
  it('按分钟速率线性推进', () => {
    expect(advanceNeed(100, -0.25, 40 * MINUTE)).toBeCloseTo(90)
    expect(advanceNeed(0, 0.33, 100 * MINUTE)).toBeCloseTo(33)
  })

  it('越界夹到 0-100', () => {
    expect(advanceNeed(10, -1, 60 * MINUTE)).toBe(0)
    expect(advanceNeed(95, 1, 60 * MINUTE)).toBe(100)
  })

  it('时钟倒退时不回血', () => {
    expect(advanceNeed(50, -0.25, -10 * MINUTE)).toBe(50)
  })
})

describe('tickNeeds', () => {
  it('清醒时饱腹与精力一起掉', () => {
    const state = { hunger: 100, energy: 100, settledAt: 0 }
    const next = tickNeeds({ state, now: 60 * MINUTE, sleeping: false })
    expect(next.hunger).toBeCloseTo(100 - NEED_RATE.hunger * 60)
    expect(next.energy).toBeCloseTo(100 - NEED_RATE.energy * 60)
    expect(next.settledAt).toBe(60 * MINUTE)
  })

  it('睡着时精力回升但照样会饿', () => {
    const state = { hunger: 60, energy: 20, settledAt: 0 }
    const next = tickNeeds({ state, now: 60 * MINUTE, sleeping: true })
    expect(next.energy).toBeCloseTo(20 + NEED_RATE.sleep * 60)
    expect(next.hunger).toBeCloseTo(60 - NEED_RATE.hunger * 60)
  })

  it('离线多久就饿多久：一次推进 8 小时饱腹见底，精力掉一半', () => {
    const state = { hunger: 100, energy: 100, settledAt: 0 }
    const next = tickNeeds({ state, now: 8 * 60 * MINUTE, sleeping: false })
    expect(next.hunger).toBe(0)
    expect(next.energy).toBeCloseTo(100 - NEED_RATE.energy * 480)
  })

  it('结算点只前进不后退', () => {
    const state = { hunger: 50, energy: 50, settledAt: 10 * MINUTE }
    expect(tickNeeds({ state, now: 0, sleeping: false }).settledAt).toBe(10 * MINUTE)
  })
})

describe('decideNeedAction', () => {
  const state = (patch: Partial<{ hunger: number; energy: number }> = {}) => ({
    hunger: 80,
    energy: 80,
    settledAt: 0,
    ...patch,
  })

  it('饿优先于困', () => {
    expect(decideNeedAction(state({ hunger: 10, energy: 5 }), false)).toBe('eat')
  })

  it('精力见底去睡', () => {
    expect(decideNeedAction(state({ energy: NEED_THRESHOLD.sleepy }), false)).toBe('sleep')
  })

  it('睡够了就醒', () => {
    expect(decideNeedAction(state({ energy: NEED_THRESHOLD.rested }), true)).toBe('none')
    expect(decideNeedAction(state({ energy: NEED_THRESHOLD.rested - 1 }), true)).toBe('sleep')
  })

  it('一切正常时什么都不做', () => {
    expect(decideNeedAction(state(), false)).toBe('none')
  })
})

describe('pickMealProduct', () => {
  const item = (patch: Partial<Parameters<typeof pickMealProduct>[0][number]> = {}) => ({
    id: 'p',
    name: '面包',
    kind: 'food',
    price: 8,
    stock: 10,
    onSale: true,
    ...patch,
  })

  it('只认食物，饮料不顶饿', () => {
    expect(pickMealProduct([item({ kind: 'drink' })])).toBeNull()
  })

  it('挑最便宜的那一个', () => {
    const picked = pickMealProduct([
      item({ id: 'a', price: 25 }),
      item({ id: 'b', price: 8 }),
      item({ id: 'c', price: 10 }),
    ])
    expect(picked?.id).toBe('b')
  })

  it('售完与下架的不算', () => {
    expect(pickMealProduct([item({ stock: 0 })])).toBeNull()
    expect(pickMealProduct([item({ onSale: false })])).toBeNull()
    expect(pickMealProduct([item({ stock: null })])).not.toBeNull()
  })
})

describe('describeNeed', () => {
  it('按十成渲染', () => {
    expect(describeNeed(100)).toBe('10 成')
    expect(describeNeed(0)).toBe('0 成')
    expect(describeNeed(34)).toBe('3 成')
  })
})

describe('initialNeedState', () => {
  it('新角色不会一落地就饿', () => {
    const state = initialNeedState(1000)
    expect(state.hunger).toBeGreaterThan(NEED_THRESHOLD.hungry)
    expect(state.energy).toBeGreaterThan(NEED_THRESHOLD.sleepy)
    expect(clampNeed(state.hunger)).toBe(state.hunger)
  })
})
