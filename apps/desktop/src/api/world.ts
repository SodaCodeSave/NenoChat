import {
  API_PREFIX,
  type WorldChatScene,
  type WorldDefinition,
  type WorldInventoryItemView,
  type WorldMapView,
  type WorldSummary,
  type WorldTransactionView,
} from '@nenochat/shared'
import { http } from './http'

const p = (path: string): string => `${API_PREFIX}${path}`

export interface WorldClockSnapshot {
  mode: 'real' | 'virtual'
  rate: number
  serverNow: number
  worldNow: number
  tz: string
  dayKey: string
  hhmm: string
}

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

export interface WorldAppointment {
  id: string; title: string; targetAt: number; tz: string
  status: 'draft' | 'confirmed'; invitedActorId: string | null; response: 'pending' | 'accepted' | 'declined' | null; due: boolean; completed?: boolean; expired?: boolean
}

export interface PropertyProposal { name: string; kind?: string; openMinute: number; closeMinute: number; products: Array<{ name: string; kind?: string; price: number }> }
export interface PropertyListing { id: string; name: string; mode: string; amount: number; period: string | null }
export interface PropertyClaim extends PropertyListing { locationId: string; actorId: string; proposal: PropertyProposal | null; businessId: string | null; leaseEndAt: number | null }
export const worldApi = {
  properties: (id: string) => http.get<{ worldNow: number; properties: PropertyListing[]; claims: PropertyClaim[] }>(p(`/world/${encodeURIComponent(id)}/properties`)),
  claimProperty: (id: string, locationId: string, actorId: string, expected: Pick<PropertyListing, 'mode' | 'amount' | 'period'>) => http.post<{ id: string }>(p(`/world/${encodeURIComponent(id)}/properties/${encodeURIComponent(locationId)}/claim`), { actorId, confirm: true, expected }),
  renewProperty: (id: string, claimId: string, expected: { amount: number; leaseEndAt: number | null }) => http.post<{ leaseEndAt: number }>(p(`/world/${encodeURIComponent(id)}/property-claims/${encodeURIComponent(claimId)}/renew`), { confirm: true, expected }),
  openProperty: (id: string, claimId: string) => http.post<{ businessId: string }>(p(`/world/${encodeURIComponent(id)}/property-claims/${encodeURIComponent(claimId)}/open`), { confirm: true }),
  households: (id: string) => http.get<{ households: Array<{ id: string; home_location_id: string; player_actor_id: string; invited_actor_id: string; response: 'pending' | 'accepted' | 'declined' | 'withdrawn' | 'ended' }>; items: Array<{ household_id: string; item_key: string; name: string; storage: 'decoration' | 'locker'; quantity: number }> }>(p(`/world/${encodeURIComponent(id)}/households`)),
  inviteHousehold: (id: string, body: { homeId: string; playerId: string; actorId: string }) => http.post<{ id: string; response: string }>(p(`/world/${encodeURIComponent(id)}/households`), body),
  retireHousehold: (id: string, householdId: string, expected: 'pending' | 'accepted') => http.post<{ response: string }>(p(`/world/${encodeURIComponent(id)}/households/${encodeURIComponent(householdId)}/retire`), { confirm: true, expected }),
  householdItem: (id: string, householdId: string, body: { itemKey: string; quantity: number; storage: 'decoration' | 'locker'; direction: 'put' | 'take' }) => http.post<{ ok: boolean }>(p(`/world/${encodeURIComponent(id)}/households/${encodeURIComponent(householdId)}/items`), body),
  agreements: (id: string) => http.get<{ agreements: Array<{ id: string; actorId: string; kind: 'ritual' | 'preference'; text: string; response: 'pending' | 'accepted' | 'declined' | 'revoked' }> }>(p(`/world/${encodeURIComponent(id)}/agreements`)),
  createAgreement: (id: string, body: { actorId: string; kind: 'ritual' | 'preference'; text: string }) => http.post<{ id: string }>(p(`/world/${encodeURIComponent(id)}/agreements`), body),
  revokeAgreement: (id: string, agreementId: string) => http.post<{ ok: boolean }>(p(`/world/${encodeURIComponent(id)}/agreements/${encodeURIComponent(agreementId)}/revoke`), {}),
  appointments: (id: string) => http.get<{ appointments: WorldAppointment[] }>(p(`/world/${encodeURIComponent(id)}/appointments`)),
  previewAppointment: (id: string, hhmm: string) => http.get<{ targetAt: number; worldNow: number; tz: string }>(p(`/world/${encodeURIComponent(id)}/appointments/preview`), { query: { hhmm } }),
  createAppointment: (id: string, body: { title: string; hhmm: string; invitedActorId?: string; expectedTargetAt?: number }) => http.post<{ id: string }>(p(`/world/${encodeURIComponent(id)}/appointments`), body),
  rescheduleAppointment: (id: string, appointmentId: string, hhmm: string, expectedTargetAt?: number) => http.patch<{ ok: boolean }>(p(`/world/${encodeURIComponent(id)}/appointments/${encodeURIComponent(appointmentId)}`), { hhmm, expectedTargetAt }),
  appointmentAction: (id: string, appointmentId: string, action: 'confirm' | 'cancel' | 'complete') => http.post<{ ok: boolean }>(p(`/world/${encodeURIComponent(id)}/appointments/${encodeURIComponent(appointmentId)}/${action}`), {}),
  receiptOptions: (worldId: string, messageId: string) => http.get<{ options: Array<{ name: string; location: string }> }>(p(`/world/${encodeURIComponent(worldId)}/action-receipts/${encodeURIComponent(messageId)}/options`)),
  templates: () => http.get<{ templates: Array<{ id: string; name: string; tz: string }> }>(p('/world/templates')),
  list: () => http.get<{ worlds: WorldSummary[] }>(p('/world')),
  create: (body: { name?: string; templateId?: string }) =>
    http.post<{ worldId: string; actorId: string }>(p('/world'), body),
  remove: (worldId: string) =>
    http.delete<{ ok: boolean; unboundSessions: number }>(p(`/world/${worldId}`)),
  map: (worldId: string) => http.get<{ map: WorldMapView }>(p(`/world/${worldId}`)),
  updateHousing: (worldId: string, actorId: string, body: { homeLocationId: string | null; tenure: 'rented' | 'owned' | null; rent: number | null; rentPeriod: 'monthly' | null }) =>
    http.patch<{ ok: boolean }>(p(`/world/${worldId}/actors/${actorId}/housing`), body),
  clock: (worldId: string) =>
    http.get<{ clock: WorldClockSnapshot }>(p(`/world/${worldId}/clock`)),
  previewClock: (worldId: string, hhmm: string) =>
    http.get<{ preview: { target: { timestamp: number; dayKey: string; hhmm: string; tz: string }; changes: string[]; omitted: number } }>(
      p(`/world/${worldId}/clock/preview`), { query: { hhmm } }),
  updateClock: (worldId: string, body: { mode?: WorldClockSnapshot['mode']; rate?: number }) =>
    http.patch<{ clock: WorldClockSnapshot }>(p(`/world/${worldId}/clock`), body),
  jumpClock: (worldId: string, body: { hhmm: string }) =>
    http.post<{ clock: WorldClockSnapshot }>(p(`/world/${worldId}/clock/jump`), body),
  mentions: (worldId: string, keyword?: string) =>
    http.get<{ candidates: WorldMentionCandidate[] }>(p(`/world/${worldId}/mentions`), {
      query: keyword ? { keyword } : undefined,
    }),
  inventory: (worldId: string) =>
    http.get<{ items: WorldInventoryItemView[] }>(p(`/world/${worldId}/inventory`)),
  inventoryAction: (worldId: string, body: { itemKey: string; quantity: number; action: 'consume' | 'give'; targetActorId?: string; note?: string; clientNonce: string }) =>
    http.post<{ summary: string }>(p(`/world/${worldId}/inventory/actions`), body),
  transactions: (worldId: string) =>
    http.get<{ transactions: WorldTransactionView[] }>(p(`/world/${worldId}/transactions`)),
  purchase: (
    worldId: string,
    body: { productId?: string; productName?: string; businessId?: string; quantity: number; clientNonce: string; expectedUnitPrice?: number; requiredLocationId?: string },
  ) => http.post<{ result: PurchaseOutcome }>(p(`/world/${worldId}/purchase`), body),
  jobs: (worldId: string) => http.get<{ jobs: WorldJobView[] }>(p(`/world/${worldId}/jobs`)),
  schedule: (worldId: string, actorId?: string) =>
    http.get<{ schedule: Array<{ shiftId: string; title: string; businessName: string; text: string; hourlyWage: number }>; sessions: WorldShiftSessionView[] }>(
      p(`/world/${worldId}/schedule`),
      { query: actorId ? { actorId } : undefined },
    ),
  move: (worldId: string, body: { locationId?: string; locationName?: string; actorId?: string }) =>
    http.post<{ locationName: string }>(p(`/world/${worldId}/move`), body),

  /* -------------------------- 定义：编辑 / 造城 -------------------------- */

  /** 整份定义：编辑页读它，保存时原样写回去 */
  definition: (worldId: string) => http.get<{ definition: WorldDefinition; revision?: number }>(p(`/world/${worldId}/definition`)),
  /** 保存整份定义；失败时 errors 是逐条原因，直接展示给用户 */
  saveDefinition: (worldId: string, definition: WorldDefinition, revision?: number) =>
    http.put<{ ok: boolean; definition?: WorldDefinition; revision?: number; errors?: string[]; added?: number; removed?: number }>(
      p(`/world/${worldId}/definition`),
      definition,
      revision === undefined ? undefined : { headers: { 'x-world-revision': String(revision) } },
    ),
  /** 一句描述造一座城：返回草稿定义与提醒，落库前可以先改 */
  generate: (body: { prompt: string; name?: string; tz?: string }) =>
    http.post<{ definition: WorldDefinition; warnings: string[] }>(p('/world/generate'), body),
  createFromDefinition: (definition: WorldDefinition) =>
    http.post<{ worldId: string; definition: WorldDefinition }>(p('/world/definition'), { definition }),

  chatScene: (conversationId: string) =>
    http.get<{ scene: WorldChatScene | null }>(p(`/ai/sessions/${conversationId}/world/scene`)),
  sessionWorld: (conversationId: string) =>
    http.get<{ world: WorldSummary | null; actorId: string | null }>(p(`/ai/sessions/${conversationId}/world`)),
  bindSession: (conversationId: string, worldId: string) =>
    http.post<{ worldId: string; actorId: string }>(p(`/ai/sessions/${conversationId}/world`), { worldId }),
  unbindSession: (conversationId: string) =>
    http.delete<{ ok: boolean }>(p(`/ai/sessions/${conversationId}/world`)),
}
