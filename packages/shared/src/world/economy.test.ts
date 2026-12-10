import { describe, expect, it } from 'vitest'
import { businessMinutes, costOf, estimateBusinessDay, NPC_SALE_CHANCE, NPC_SALE_SLOT_MINUTES } from './economy'
import { RIVERSIDE_TEMPLATE } from './template'

describe('businessMinutes', () => {
  it('开闭相同表示全天', () => {
    expect(businessMinutes(0, 0)).toBe(1440)
    expect(businessMinutes(600, 600)).toBe(1440)
  })

  it('当天内直接相减', () => {
    expect(businessMinutes(420, 1260)).toBe(840)
  })

  it('跨夜补到第二天', () => {
    expect(businessMinutes(1320, 360)).toBe(480)
  })
})

describe('costOf', () => {
  it('按比例算，但不会是零', () => {
    expect(costOf(22)).toBe(9)
    expect(costOf(12)).toBe(5)
    expect(costOf(1)).toBe(1)
  })
})

describe('estimateBusinessDay', () => {
  const shop = {
    openMinute: 420,
    closeMinute: 1260,
    rent: 400,
    products: [
      { price: 18 },
      { price: 22 },
      { price: 30 },
    ],
    jobs: [{ hourlyWage: 11, startMinute: 0, endMinute: 780, openings: 2 }],
  }

  it('客单量按时间槽与到店概率算', () => {
    const day = estimateBusinessDay(shop)
    expect(day.sales).toBe(Math.floor((840 / NPC_SALE_SLOT_MINUTES) * NPC_SALE_CHANCE))
  })

  it('毛利按售价减进价累计', () => {
    const day = estimateBusinessDay(shop)
    const perSale = (18 - costOf(18) + (22 - costOf(22)) + (30 - costOf(30))) / 3
    expect(day.margin).toBe(Math.round(day.sales * perSale))
  })

  it('工资按岗位满员与班次时长折算', () => {
    const day = estimateBusinessDay(shop)
    expect(day.wage).toBe(11 * 13 * 2)
  })

  it('净利 = 毛利 − 工资 − 房租', () => {
    const day = estimateBusinessDay(shop)
    expect(day.net).toBe(day.margin - day.wage - day.rent)
  })
})

describe('内置模板能不能活下去', () => {
  it('每家店满员运营时都不会立刻破产', () => {
    for (const business of RIVERSIDE_TEMPLATE.businesses) {
      const day = estimateBusinessDay({
        openMinute: business.openMinute,
        closeMinute: business.closeMinute,
        rent: business.rent,
        products: business.products.map((product) => ({ price: product.price })),
        jobs: business.jobs.map((job) => ({
          hourlyWage: job.hourlyWage,
          startMinute: job.startMinute,
          endMinute: job.endMinute,
          openings: job.openings,
        })),
      })
      expect(day.net, `${business.name} 满员就亏，AI 上班当天就会被欠薪`).toBeGreaterThan(0)
      // 工资吃光毛利时，店只在靠运气硬撑，改一次客流就崩
      expect(day.wageRatio, `${business.name} 的工资占毛利太高`).toBeLessThan(0.8)
    }
  })

  it('打一份全班够吃一天三顿，但不至于存下大钱', () => {
    const cheapestMeal = Math.min(
      ...RIVERSIDE_TEMPLATE.businesses.flatMap((business) =>
        business.products.filter((product) => product.kind === 'food').map((product) => product.price),
      ),
    )
    const expensiveMeal = Math.max(
      ...RIVERSIDE_TEMPLATE.businesses.flatMap((business) =>
        business.products.filter((product) => product.kind === 'food').map((product) => product.price),
      ),
    )

    // 便利店白班 8 小时的收入
    const dayPay = 9 * 8
    expect(dayPay).toBeGreaterThan(cheapestMeal * 3)
    expect(dayPay).toBeLessThan(expensiveMeal * 3 + cheap(expensiveMeal))
  })
})

/** 一顿饭的浮动余量：省着吃与正常吃之间的差 */
function cheap(price: number): number {
  return price * 1.5
}
