import { describe, expect, it } from 'vitest'
import { PROACTIVE_CAP_STEPS, type PresetStep } from './preset-steps'

/** 与服务端字段的取值范围对齐，档位超出范围会被 clamp 成别的值，滑杆就会骗人 */
const BOUNDS: Record<string, { min: number; max: number }> = {
  maxPerDay: { min: 0, max: 998 },
  minIdleHours: { min: 0, max: 720 },
  chanceProbability: { min: 0, max: 100 },
  chanceCooldownMinutes: { min: 0, max: 1440 },
  momentsPostsPerDay: { min: 0, max: 10 },
  momentsCommentsPerDay: { min: 0, max: 20 },
  momentsLikesPerDay: { min: 0, max: 20 },
  groupRepliesPerDay: { min: 0, max: 50 },
  groupAutonomyPerDay: { min: 0, max: 10 },
  groupRepliesPerMessage: { min: 1, max: 5 },
  groupReplyProbability: { min: 0, max: 100 },
  groupReplyCooldownMinutes: { min: 0, max: 1440 },
}

const entries = Object.entries(PROACTIVE_CAP_STEPS)

describe('预设档位表', () => {
  it('每项上限都有档位，且每个档位都有名字和值', () => {
    expect(entries.map(([key]) => key).sort()).toEqual(Object.keys(BOUNDS).sort())
    for (const [, steps] of entries) {
      expect(steps.length).toBeGreaterThanOrEqual(3)
      for (const step of steps) {
        expect(step.label.trim()).not.toBe('')
        expect(step.value === null || typeof step.value === 'number').toBe(true)
      }
    }
  })

  it('数值档位不超过字段范围，且档位内不重复', () => {
    for (const [key, steps] of entries) {
      const bounds = BOUNDS[key]
      const values = steps
        .map((step) => step.value)
        .filter((value): value is number => typeof value === 'number' && value >= 0)
      expect(new Set(values).size).toBe(values.length)
      for (const value of values) {
        expect(value).toBeGreaterThanOrEqual(bounds.min)
        expect(value).toBeLessThanOrEqual(bounds.max)
      }
    }
  })

  it('数值档位按从小到大排，「不设上限」的 -1 永远在最后一格', () => {
    for (const [key, steps] of entries) {
      const values = steps
        .map((step) => step.value)
        .filter((value): value is number => typeof value === 'number' && value >= 0)
      expect([...values].sort((a, b) => a - b)).toEqual(values)

      const de = steps.findIndex((step) => step.value === -1)
      if (de >= 0) {
        expect(de).toBe(steps.length - 1)
        // 只有带每日配额的字段才允许 -1，其余设了也没意义
        expect([
          'maxPerDay',
          'momentsPostsPerDay',
          'momentsCommentsPerDay',
          'momentsLikesPerDay',
          'groupRepliesPerDay',
          'groupAutonomyPerDay',
        ]).toContain(key)
      }
    }
  })

  it('「交给模型判断」的 null 档排在第一位，避免滑杆中段出现空档', () => {
    for (const [key, steps] of entries) {
      const empty = steps.findIndex((step) => step.value === null)
      if (empty >= 0) {
        expect(empty).toBe(0)
        expect(['groupReplyProbability', 'groupReplyCooldownMinutes']).toContain(key)
      }
    }
  })

  it('档位值不重复地覆盖默认值，方便用户一眼对回默认档', () => {
    const defaults: Record<string, number | null> = {
      maxPerDay: 1,
      minIdleHours: 6,
      chanceProbability: 10,
      chanceCooldownMinutes: 60,
      momentsPostsPerDay: 1,
      momentsCommentsPerDay: 3,
      momentsLikesPerDay: 3,
      groupRepliesPerDay: 12,
      groupAutonomyPerDay: 1,
      groupRepliesPerMessage: 2,
      groupReplyProbability: null,
      groupReplyCooldownMinutes: null,
    }
    for (const [key, value] of Object.entries(defaults)) {
      const steps: PresetStep[] = PROACTIVE_CAP_STEPS[key]
      expect(steps.some((step) => step.value === value)).toBe(true)
    }
  })
})
