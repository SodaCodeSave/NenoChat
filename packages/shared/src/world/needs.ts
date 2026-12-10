/**
 * 需求：饿与困。
 *
 * 世界时间是 1:1 的现实时间，所以 need 必须按「上次结算时刻到现在的真实时长」
 * 线性推导，不能在定时器里逐 tick 累加——客户端关着的时候人一样会饿。
 *
 * 这里只有纯函数：读库、扣钱、挪人都在服务端做。
 */

export type NeedKey = 'hunger' | 'energy'

/** 0 = 见底，100 = 满 */
export const NEED_MAX = 100

/** 每分钟的衰减（负）与恢复（正）速率 */
export const NEED_RATE = {
  /** 饱腹：约 400 分钟（接近 7 小时）从满到空，一天正好三顿 */
  hunger: 0.25,
  /** 精力：清醒时约 16 小时耗尽，撑满一个白天 */
  energy: 0.1,
  /** 睡在家里时精力回复速率，约 5 小时睡满 */
  sleep: 0.33,
} as const

export const NEED_THRESHOLD = {
  /** 低于此值就该找吃的 */
  hungry: 30,
  /** 低于此值就该去睡 */
  sleepy: 15,
  /** 睡到这个值以上算睡够 */
  rested: 90,
  /** 一顿饭补回的饱腹 */
  meal: 55,
} as const

export interface NeedState {
  hunger: number
  energy: number
  /** 上次结算时刻，推导的起点 */
  settledAt: number
}

export function clampNeed(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(NEED_MAX, Math.max(0, value))
}

/** 按分钟速率推进一段时间；时钟倒退时保持原值，不让人凭空回血 */
export function advanceNeed(value: number, ratePerMinute: number, elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return clampNeed(value)
  return clampNeed(value + (ratePerMinute * elapsedMs) / 60_000)
}

/** 把状态推到 now；结算点只前进不后退 */
export function tickNeeds(input: { state: NeedState; now: number; sleeping: boolean }): NeedState {
  const elapsed = Math.max(0, input.now - input.state.settledAt)
  return {
    hunger: advanceNeed(input.state.hunger, -NEED_RATE.hunger, elapsed),
    energy: advanceNeed(input.state.energy, input.sleeping ? NEED_RATE.sleep : -NEED_RATE.energy, elapsed),
    settledAt: Math.max(input.state.settledAt, input.now),
  }
}

/** 新接入的角色不会一落地就饿：给一个偏饱的起点 */
export function initialNeedState(now: number, seed = 80): NeedState {
  return { hunger: clampNeed(seed), energy: clampNeed(seed), settledAt: now }
}

/**
 * 此刻该做什么。
 * 饿优先于困：饿着躺下也睡不着，而且饿死比困死难看。
 */
export type NeedAction = 'eat' | 'sleep' | 'none'

export function decideNeedAction(state: NeedState, sleeping: boolean): NeedAction {
  if (state.hunger <= NEED_THRESHOLD.hungry) return 'eat'
  if (sleeping) return state.energy >= NEED_THRESHOLD.rested ? 'none' : 'sleep'
  if (state.energy <= NEED_THRESHOLD.sleepy) return 'sleep'
  return 'none'
}

export interface MealCandidate {
  id: string
  name: string
  kind: string
  price: number
  stock: number | null
  onSale: boolean
}

/**
 * 挑一顿饭：只认 kind='food'，咖啡和矿泉水不顶饿。
 * 买得起的前提下挑最便宜的——设定上他们本来就常常没钱。
 */
export function pickMealProduct(candidates: MealCandidate[]): MealCandidate | null {
  const edible = candidates.filter(
    (item) => item.kind === 'food' && item.onSale && (item.stock === null || item.stock > 0),
  )
  if (edible.length === 0) return null
  return edible.reduce((cheapest, item) => (item.price < cheapest.price ? item : cheapest))
}

/** 十成制的口语描述，直接进提示词 */
export function describeNeed(value: number): string {
  const tenth = Math.round(clampNeed(value) / 10)
  return `${tenth} 成`
}
