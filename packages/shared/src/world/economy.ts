/**
 * 小镇经济：客流、进价、房租与一店一天的收支体检。
 *
 * 模板只写售价与库存，进价一律按售价的比例算——让模板或模型随手定价，
 * 账面几天就会走偏，AI 的日子也就没法核算了。
 */

/** 路人顾客每多少分钟最多来一位 */
export const NPC_SALE_SLOT_MINUTES = 10

/** 不是每个时间槽都有人进门，大约三分之二 */
export const NPC_SALE_CHANCE = 2 / 3

/** 进价占售价的比例 */
export const PRODUCT_COST_RATIO = 0.4

/** 一件商品的进价；再便宜的东西也有成本，不能压到 0 */
export function costOf(price: number): number {
  return Math.max(1, Math.round(price * PRODUCT_COST_RATIO))
}

/** 营业时长（分钟）：open === close 表示全天，close < open 表示跨夜 */
export function businessMinutes(openMinute: number, closeMinute: number): number {
  if (openMinute === closeMinute) return 1440
  if (closeMinute > openMinute) return closeMinute - openMinute
  return 1440 - openMinute + closeMinute
}

/** 房租占毛利的比例：AI 造城没法人工定价，就按毛利给一个不会把店压死的数 */
export const RENT_MARGIN_RATIO = 0.35

export function defaultRentFor(margin: number): number {
  return Math.max(0, Math.round(margin * RENT_MARGIN_RATIO))
}

export interface EconomyProduct {
  price: number
  /** 缺省按 costOf(price) 计 */
  cost?: number
  onSale?: boolean
}

export interface EconomyJob {
  hourlyWage: number
  startMinute: number
  endMinute: number
  openings: number
}

export interface EconomyInput {
  openMinute: number
  closeMinute: number
  /** 每天的房租，从店铺营收里扣 */
  rent: number
  products: EconomyProduct[]
  jobs: EconomyJob[]
}

export interface EconomyDay {
  /** 一天大概成交几单 */
  sales: number
  /** 毛利合计：每单按「售价 − 进价」入账 */
  margin: number
  /** 岗位全部招满时的日薪合计 */
  wage: number
  rent: number
  net: number
  /** 工资 / 毛利；越高说明这家店越容易被欠薪拖垮 */
  wageRatio: number
}

/**
 * 估一家店一天的账。
 * 只是估算：真实客流由规则按时间槽产生，这里给的是「满员、正常客流」下的期望值，
 * 用来在建城时拦下必然破产的配置。
 */
export function estimateBusinessDay(input: EconomyInput): EconomyDay {
  const minutes = businessMinutes(input.openMinute, input.closeMinute)
  const sales = Math.floor((minutes / NPC_SALE_SLOT_MINUTES) * NPC_SALE_CHANCE)

  const sellable = input.products.filter((product) => product.onSale !== false)
  const marginPerSale =
    sellable.length > 0
      ? sellable.reduce((sum, product) => sum + (product.price - (product.cost ?? costOf(product.price))), 0) /
        sellable.length
      : 0

  const wage = input.jobs.reduce((sum, job) => {
    const shiftMinutes = Math.max(0, job.endMinute - job.startMinute) || 1440
    return sum + Math.round((job.hourlyWage * shiftMinutes) / 60) * job.openings
  }, 0)

  const margin = Math.round(sales * marginPerSale)
  return {
    sales,
    margin,
    wage,
    rent: input.rent,
    net: margin - wage - input.rent,
    wageRatio: margin > 0 ? wage / margin : 1,
  }
}
