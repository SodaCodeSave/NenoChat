import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import type { WorldChatScene } from '@nenochat/shared'
import { ApiError } from '@/api/http'
import { worldApi, type WorldMentionCandidate } from '@/api/world'
import { wsClient } from '@/realtime/ws-client'

const REFRESH_MS = 45_000
const SETTLE_MS = 220

/** 只保留当前服务器、账号、会话的快照；上一页未完成的请求不能写到新页面。 */
export function useWorldChatScene(
  getScope: () => { key: string; conversationId: string } | null,
) {
  const scene = shallowRef<WorldChatScene | null>(null)
  const worldId = shallowRef<string | null | undefined>(undefined)
  const fallback = shallowRef<WorldMentionCandidate[]>([])
  const worldActors = computed<WorldMentionCandidate[]>(() =>
    scene.value ? scene.value.people.filter((person) => person.canMention) : fallback.value,
  )
  let active = getScope()
  let sequence = 0
  let busy = false
  let queued = false
  let oldServer = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function schedule(): void {
    if (!active || document.visibilityState === 'hidden') return
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      void refresh()
    }, SETTLE_MS)
  }

  async function refresh(): Promise<void> {
    const scope = active
    if (!scope || document.visibilityState === 'hidden') return
    if (busy) {
      queued = true
      return
    }
    const ticket = sequence
    busy = true
    try {
      if (!oldServer) {
        try {
          const result = await worldApi.chatScene(scope.conversationId)
          if (sequence !== ticket) return
          scene.value = result.scene
          worldId.value = result.scene?.worldId ?? null
          fallback.value = []
          return
        } catch (error) {
          if (sequence !== ticket) return
          if (!(error instanceof ApiError) || error.status !== 404) throw error
        }
      }
      // 老服务器支持原来的 @ 功能，但没有可信的当前场景，不凭空渲染场景条。
      const binding = await worldApi.sessionWorld(scope.conversationId)
      if (sequence !== ticket) return
      oldServer = true
      worldId.value = binding.world?.id ?? null
      if (!binding.world) {
        fallback.value = []
        return
      }
      const result = await worldApi.mentions(binding.world.id)
      if (sequence === ticket) fallback.value = result.candidates
    } catch {
      if (sequence === ticket) {
        scene.value = null
        fallback.value = []
      }
    } finally {
      if (sequence === ticket) {
        busy = false
        if (queued) {
          queued = false
          schedule()
        }
      }
    }
  }

  const stop = watch(() => getScope()?.key ?? null, () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    sequence++
    active = getScope()
    busy = false
    queued = false
    oldServer = false
    scene.value = null
    worldId.value = undefined
    fallback.value = []
    void refresh()
  }, { immediate: true, flush: 'sync' })

  function wake(): void {
    // 服务可能在旧版页面仍开着时完成更新。
    if (oldServer) oldServer = false
    schedule()
  }

  const off = [
    wsClient.on('auth.ok', wake),
    wsClient.on('ai.done', (event) => {
      if (event.conversationId === active?.conversationId && worldId.value !== null) schedule()
    }),
    wsClient.on('message.created', (event) => {
      if (
        event.message.conversationId === active?.conversationId
        && worldId.value !== null
        && (event.message.senderType === 'system' || event.message.senderType === 'actor')
      ) schedule()
    }),
  ]
  window.addEventListener('focus', wake)
  window.addEventListener('online', wake)
  document.addEventListener('visibilitychange', wake)
  const periodic = setInterval(() => {
    if (worldId.value) schedule()
  }, REFRESH_MS)
  onScopeDispose(() => {
    stop()
    sequence++
    if (timer !== undefined) clearTimeout(timer)
    clearInterval(periodic)
    for (const unsubscribe of off) unsubscribe()
    window.removeEventListener('focus', wake)
    window.removeEventListener('online', wake)
    document.removeEventListener('visibilitychange', wake)
  })

  return { scene, worldId, worldActors, refresh }
}
