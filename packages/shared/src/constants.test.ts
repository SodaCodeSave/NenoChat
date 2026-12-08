import { describe, expect, it } from 'vitest'
import { AI_CONTEXT_LIMITS, AI_CONTEXT_TIERS, AI_CONTEXT_TIER_LABELS, deriveContextBudget } from './constants'

describe('上下文档位表', () => {
  it('档位枚举与预设表一一对应，没有漏配的档', () => {
    expect(Object.keys(AI_CONTEXT_LIMITS).sort()).toEqual([...AI_CONTEXT_TIERS].sort())
    for (const tier of AI_CONTEXT_TIERS) {
      expect(AI_CONTEXT_LIMITS[tier].tier).toBe(tier)
    }
  })

  it('每档都有中文名，最低档叫经济', () => {
    expect(Object.keys(AI_CONTEXT_TIER_LABELS).sort()).toEqual([...AI_CONTEXT_TIERS].sort())
    expect(AI_CONTEXT_TIER_LABELS[AI_CONTEXT_TIERS[0]]).toBe('经济')
    for (const tier of AI_CONTEXT_TIERS) expect(AI_CONTEXT_TIER_LABELS[tier].trim()).not.toBe('')
  })

  it('档位从省到费逐级变大，滑杆才能一路往右越来越贵', () => {
    const keys = ['historyMessages', 'historyTokens', 'personaTokens', 'memoryTokens', 'connectorTokens'] as const
    let prev: (typeof AI_CONTEXT_LIMITS)[keyof typeof AI_CONTEXT_LIMITS] | null = null
    for (const tier of AI_CONTEXT_TIERS) {
      const next = AI_CONTEXT_LIMITS[tier]
      if (prev) {
        for (const key of keys) expect(next[key]).toBeGreaterThan(prev[key])
      }
      prev = next
    }
    expect(prev).not.toBeNull()
  })

  it('人设子预算之和不超过人设总量，尾部不会被静默砍掉', () => {
    for (const tier of AI_CONTEXT_TIERS) {
      const budget = deriveContextBudget(AI_CONTEXT_LIMITS[tier])
      expect(budget.instructions + budget.definition).toBeLessThanOrEqual(budget.system)
    }
  })

  it('各档推导出的总量也在逐级变大', () => {
    const totals = AI_CONTEXT_TIERS.map((tier) => {
      const budget = deriveContextBudget(AI_CONTEXT_LIMITS[tier])
      return budget.recent + budget.system + budget.connector
    })
    expect([...totals].sort((a, b) => a - b)).toEqual(totals)
  })
})
