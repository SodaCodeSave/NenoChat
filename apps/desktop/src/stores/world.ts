import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { WorldInventoryItemView, WorldMapView, WorldSummary, WorldTransactionView } from '@nenochat/shared'
import {
  worldApi,
  type WorldJobView,
  type WorldMentionCandidate,
  type WorldShiftSessionView,
  type PurchaseOutcome,
} from '@/api/world'

/**
 * World 观察层的数据面。
 * 会话与世界的绑定按 sessionId 缓存；地图、钱包、候选人物按 worldId 缓存。
 */
export const useWorldStore = defineStore('world', () => {
  const worlds = ref<WorldSummary[]>([])
  const selectedWorldId = ref<string | null>(null)
  const maps = ref<Record<string, WorldMapView>>({})
  const mapFailures = ref<Record<string, boolean>>({})
  const inventory = ref<Record<string, WorldInventoryItemView[]>>({})
  const transactions = ref<Record<string, WorldTransactionView[]>>({})
  const candidates = ref<Record<string, WorldMentionCandidate[]>>({})
  const jobs = ref<Record<string, WorldJobView[]>>({})
  const schedule = ref<
    Record<string, Array<{ shiftId: string; title: string; businessName: string; text: string; hourlyWage: number }>>
  >({})
  const sessions = ref<Record<string, WorldShiftSessionView[]>>({})
  /** 会话 → 接入的 worldId；null 表示明确查过且没接 */
  const sessionWorld = ref<Record<string, string | null>>({})
  const loading = ref(false)

  const worldsLoaded = ref(false)
  const templates = ref<Array<{ id: string; name: string; tz: string }>>([])

  async function loadWorlds(force = false): Promise<void> {
    if (worldsLoaded.value && !force) return
    try {
      const result = await worldApi.list()
      worlds.value = result.worlds
      worldsLoaded.value = true
    } catch {
      /* 拉不到就保持空列表 */
    }
  }

  /** 模板清单：列表页拿它把 templateId 翻成可读的名字 */
  async function loadTemplates(): Promise<Array<{ id: string; name: string; tz: string }>> {
    try {
      const result = await worldApi.templates()
      templates.value = result.templates
      return result.templates
    } catch {
      return templates.value
    }
  }

  async function createWorld(name?: string): Promise<string | null> {
    try {
      const created = await worldApi.create(name ? { name } : {})
      worldsLoaded.value = false
      await loadWorlds(true)
      return created.worldId
    } catch {
      return null
    }
  }

  /** 删除世界并清掉本地缓存；返回被解绑的会话数，失败返回 null */
  async function deleteWorld(worldId: string): Promise<number | null> {
    try {
      const result = await worldApi.remove(worldId)
      if (!result.ok) return null
      worlds.value = worlds.value.filter((row) => row.id !== worldId)
      if (selectedWorldId.value === worldId) selectedWorldId.value = null
      delete maps.value[worldId]
      delete mapFailures.value[worldId]
      delete inventory.value[worldId]
      delete transactions.value[worldId]
      delete candidates.value[worldId]
      delete jobs.value[worldId]
      delete schedule.value[worldId]
      delete sessions.value[worldId]
      for (const [conversationId, boundWorldId] of Object.entries(sessionWorld.value)) {
        if (boundWorldId === worldId) sessionWorld.value[conversationId] = null
      }
      worldsLoaded.value = true
      return result.unboundSessions
    } catch {
      return null
    }
  }

  async function loadMap(worldId: string, current: () => boolean = () => true): Promise<WorldMapView | null> {
    if (current()) selectedWorldId.value = worldId
    loading.value = true
    try {
      const result = await worldApi.map(worldId)
      if (!current()) return null
      maps.value[worldId] = result.map
      delete mapFailures.value[worldId]
      return result.map
    } catch {
      if (!current()) return null
      mapFailures.value[worldId] = true
      return maps.value[worldId] ?? null
    } finally {
      loading.value = false
    }
  }

  async function loadInventory(worldId: string, current: () => boolean = () => true): Promise<boolean> {
    try {
      const result = await worldApi.inventory(worldId)
      if (!current()) return false
      inventory.value[worldId] = result.items
      return true
    } catch {
      return false
    }
  }

  async function loadTransactions(worldId: string, current: () => boolean = () => true): Promise<boolean> {
    try {
      const result = await worldApi.transactions(worldId)
      if (!current()) return false
      transactions.value[worldId] = result.transactions
      return true
    } catch {
      return false
    }
  }

  /** @ 候选：只在世界会话里拉，失败静默 */
  async function loadJobs(worldId: string, current: () => boolean = () => true): Promise<boolean> {
    try {
      const result = await worldApi.jobs(worldId)
      if (!current()) return false
      jobs.value[worldId] = result.jobs
      return true
    } catch {
      return false
    }
  }

  async function loadSchedule(worldId: string, actorId?: string, current: () => boolean = () => true): Promise<boolean> {
    try {
      const result = await worldApi.schedule(worldId, actorId)
      if (!current()) return false
      schedule.value[worldId] = result.schedule
      sessions.value[worldId] = result.sessions
      return true
    } catch {
      return false
    }
  }

  async function loadCandidates(worldId: string, keyword?: string): Promise<WorldMentionCandidate[]> {
    try {
      const result = await worldApi.mentions(worldId, keyword)
      candidates.value[worldId] = result.candidates
      return result.candidates
    } catch {
      return candidates.value[worldId] ?? []
    }
  }

  async function loadSessionWorld(conversationId: string): Promise<string | null> {
    if (conversationId in sessionWorld.value) return sessionWorld.value[conversationId] ?? null
    try {
      const result = await worldApi.sessionWorld(conversationId)
      sessionWorld.value[conversationId] = result.world?.id ?? null
      return sessionWorld.value[conversationId]
    } catch {
      return null
    }
  }

  async function bindSession(conversationId: string, worldId: string): Promise<boolean> {
    try {
      await worldApi.bindSession(conversationId, worldId)
      sessionWorld.value[conversationId] = worldId
      return true
    } catch {
      return false
    }
  }

  async function unbindSession(conversationId: string): Promise<boolean> {
    try {
      await worldApi.unbindSession(conversationId)
      sessionWorld.value[conversationId] = null
      return true
    } catch {
      return false
    }
  }

  async function purchase(
    worldId: string,
    body: { productId: string; quantity: number; clientNonce: string; expectedUnitPrice?: number; requiredLocationId?: string },
  ): Promise<PurchaseOutcome | null> {
    try {
      const result = await worldApi.purchase(worldId, body)
      await Promise.all([loadMap(worldId), loadInventory(worldId)])
      return result.result
    } catch {
      return null
    }
  }

  async function move(worldId: string, locationId: string): Promise<boolean> {
    try {
      await worldApi.move(worldId, { locationId })
      await loadMap(worldId)
      return true
    } catch {
      return false
    }
  }

  const candidateListOf = (worldId: string): WorldMentionCandidate[] => candidates.value[worldId] ?? []
  const mapOf = (worldId: string): WorldMapView | null => maps.value[worldId] ?? null
  const worldOf = (worldId: string): WorldSummary | null =>
    worlds.value.find((row) => row.id === worldId) ?? null

  return {
    worlds,
    selectedWorldId,
    templates,
    loadTemplates,
    maps,
    mapFailures,
    inventory,
    transactions,
    sessionWorld,
    loading,
    loadWorlds,
    createWorld,
    deleteWorld,
    loadMap,
    loadInventory,
    loadTransactions,
    loadCandidates,
    loadJobs,
    loadSchedule,
    jobs,
    schedule,
    sessions,
    loadSessionWorld,
    bindSession,
    unbindSession,
    purchase,
    move,
    mapOf,
    worldOf,
    candidateListOf,
  }
})
