/**
 * World 的对外视图类型。服务端组装、客户端渲染共用，
 * 保证「地图上看到的」和「聊天里说得出来的」是同一份数据。
 */

import type { WorldClockSnapshot } from './time'

export interface WorldChatScenePerson {
  actorId: string
  name: string
  role: string
  locationName: string | null
  present: boolean
  canMention: boolean
}

export interface WorldChatScene {
  worldId: string
  locationName: string | null
  people: WorldChatScenePerson[]
  /** 仅虚拟时钟模式提供；旧服务端或现实模式均可省略。 */
  clock?: WorldClockSnapshot
}

export interface WorldSummary {
  id: string
  ownerId: string
  name: string
  templateId: string
  tz: string
  currency: string
  createdAt: number
}

export interface WorldLocationView {
  id: string
  key: string
  name: string
  kind: 'business' | 'public' | 'home'
  description: string
  x: number
  y: number
  w: number
  h: number
}

export interface WorldProductView {
  id: string
  key: string
  name: string
  kind: string
  price: number
  stock: number | null
  onSale: boolean
  soldOut: boolean
}

export interface WorldBusinessView {
  id: string
  key: string
  name: string
  kind: string
  description: string
  locationId: string
  openMinute: number
  closeMinute: number
  open: boolean
  lastPurchaseProductId?: string | null
  products: WorldProductView[]
}

export interface WorldActorView {
  id: string
  worldId: string
  kind: 'user' | 'ai' | 'npc'
  name: string
  /** 旧服务端可能不提供头像 */
  avatarUrl?: string | null
  /** npc 的职务 / ai 的角色定位 / user 的「你」 */
  role: string
  locationId: string | null
  locationName: string | null
  activity: string
  activityKind: string
  shiftEndsAt?: string | null
  jobTitle: string
  jobBusinessName: string | null
  homeLocationId?: string | null
  homeLocationName?: string | null
  housingTenure?: 'rented' | 'owned' | null
  housingRent?: number | null
  housingRentPeriod?: 'monthly' | null
  /** 自己是这个 Actor 时为真 */
  isSelf: boolean
}

export interface WorldWalletView {
  balance: number
  totalIncome: number
  totalExpense: number
  todayIncome: number
}

export interface WorldInventoryItemView {
  key: string
  name: string
  kind: string
  quantity: number
}

export interface WorldTransactionView {
  id: string
  kind: string
  amount: number
  balanceAfter: number
  businessName: string | null
  productName: string | null
  quantity: number
  memo: string
  createdAt: number
}

export interface WorldEventView {
  id: string
  kind: string
  summary: string
  actorName: string | null
  locationId?: string | null
  createdAt: number
}

/** 地图一次性取完：地点 + 商店 + 人物，客户端不做二次请求 */
export interface WorldMapView {
  world: WorldSummary
  clock: {
    dayKey: string
    hhmm: string
    weekdayName: string
    label: string
  }
  locations: WorldLocationView[]
  businesses: WorldBusinessView[]
  actors: WorldActorView[]
  /** 当前用户在 World 里的 Actor；未创建时为 null */
  selfActorId: string | null
  wallet: WorldWalletView | null
  recentEvents: WorldEventView[]
}
