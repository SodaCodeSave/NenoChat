import {
  API_PREFIX,
  type WorldInventoryItemView,
  type WorldMapView,
  type WorldSummary,
  type WorldTransactionView,
} from '@nenochat/shared'
import { http } from './http'

const p = (path: string): string => `${API_PREFIX}${path}`

export interface WorldMentionCandidate {
  actorId: string
  name: string
  role: string
  locationName: string | null
  present: boolean
}

export interface WorldJobView {
  id: string
  title: string
  description: string
  businessId: string
  businessName: string
  locationId: string
  hourlyWage: number
  shiftText: string
  openings: number
  hired: number
  hasVacancy: boolean
}

export interface WorldShiftSessionView {
  id: string
  dayKey: string
  startedAt: number
  endedAt: number | null
  minutes: number | null
  wage: number | null
  status: string
}

export interface PurchaseOutcome {
  ok: boolean
  reason?: string
  replayed?: boolean
  transactionId?: string
  balanceBefore?: number
  balanceAfter?: number
  price?: number
  quantity?: number
  total?: number
  productName?: string
  businessName?: string
  detail?: string
}

export const worldApi = {
  templates: () => http.get<{ templates: Array<{ id: string; name: string; tz: string }> }>(p('/world/templates')),
  list: () => http.get<{ worlds: WorldSummary[] }>(p('/world')),
  create: (body: { name?: string; templateId?: string }) =>
    http.post<{ worldId: string; actorId: string }>(p('/world'), body),
  map: (worldId: string) => http.get<{ map: WorldMapView }>(p(`/world/${worldId}`)),
  mentions: (worldId: string, keyword?: string) =>
    http.get<{ candidates: WorldMentionCandidate[] }>(p(`/world/${worldId}/mentions`), {
      query: keyword ? { keyword } : undefined,
    }),
  inventory: (worldId: string) =>
    http.get<{ items: WorldInventoryItemView[] }>(p(`/world/${worldId}/inventory`)),
  transactions: (worldId: string) =>
    http.get<{ transactions: WorldTransactionView[] }>(p(`/world/${worldId}/transactions`)),
  purchase: (
    worldId: string,
    body: { productId?: string; productName?: string; businessId?: string; quantity: number; clientNonce: string },
  ) => http.post<{ result: PurchaseOutcome }>(p(`/world/${worldId}/purchase`), body),
  jobs: (worldId: string) => http.get<{ jobs: WorldJobView[] }>(p(`/world/${worldId}/jobs`)),
  schedule: (worldId: string, actorId?: string) =>
    http.get<{ schedule: Array<{ shiftId: string; title: string; businessName: string; text: string; hourlyWage: number }>; sessions: WorldShiftSessionView[] }>(
      p(`/world/${worldId}/schedule`),
      { query: actorId ? { actorId } : undefined },
    ),
  move: (worldId: string, body: { locationId?: string; locationName?: string; actorId?: string }) =>
    http.post<{ locationName: string }>(p(`/world/${worldId}/move`), body),

  sessionWorld: (conversationId: string) =>
    http.get<{ world: WorldSummary | null; actorId: string | null }>(p(`/ai/sessions/${conversationId}/world`)),
  bindSession: (conversationId: string, worldId: string) =>
    http.post<{ worldId: string; actorId: string }>(p(`/ai/sessions/${conversationId}/world`), { worldId }),
  unbindSession: (conversationId: string) =>
    http.delete<{ ok: boolean }>(p(`/ai/sessions/${conversationId}/world`)),
}
