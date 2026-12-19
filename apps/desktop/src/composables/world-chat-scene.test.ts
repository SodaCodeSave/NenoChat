// @vitest-environment happy-dom
import { effectScope, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/http'
import { useWorldChatScene } from './world-chat-scene'

const api = vi.hoisted(() => ({ chatScene: vi.fn(), sessionWorld: vi.fn(), mentions: vi.fn() }))
const socket = vi.hoisted(() => new Map<string, (event: unknown) => void>())
vi.mock('@/api/world', () => ({ worldApi: api }))
vi.mock('@/realtime/ws-client', () => ({
  wsClient: {
    on(event: string, callback: (event: unknown) => void) {
      socket.set(event, callback)
      return () => socket.delete(event)
    },
  },
}))

const mockScene = (locationName: string, npcId: string) => ({
  worldId: 'world',
  locationName,
  people: [
    { actorId: 'ai', name: '小满', role: 'AI 角色', locationName, present: true, canMention: false },
    { actorId: npcId, name: '周叔', role: '店员', locationName, present: true, canMention: true },
  ],
})

describe('聊天场景快照', () => {
  let scope: ReturnType<typeof effectScope>
  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetAllMocks()
    scope = effectScope()
  })
  afterEach(() => {
    scope.stop()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('本会话回合完成后更新地点和 @ 候选，忽略别的会话，掉线重连后再拉取', async () => {
    api.chatScene.mockResolvedValueOnce({ scene: mockScene('街道', 'old') })
      .mockResolvedValueOnce({ scene: mockScene('咖啡馆', 'new') })
      .mockResolvedValueOnce({ scene: mockScene('家', 'next') })
    const state = scope.run(() => useWorldChatScene(() => ({ key: 'server/user/chat', conversationId: 'chat' })))!
    await vi.advanceTimersByTimeAsync(0)
    expect(state.scene.value?.locationName).toBe('街道')
    expect(state.worldActors.value.map((person) => person.actorId)).toEqual(['old'])

    socket.get('ai.done')?.({ conversationId: 'other' })
    await vi.advanceTimersByTimeAsync(300)
    expect(api.chatScene).toHaveBeenCalledTimes(1)

    socket.get('ai.done')?.({ conversationId: 'chat' })
    socket.get('message.created')?.({ message: { conversationId: 'chat', senderType: 'system' } })
    await vi.advanceTimersByTimeAsync(300)
    expect(api.chatScene).toHaveBeenCalledTimes(2)
    expect(state.scene.value?.locationName).toBe('咖啡馆')
    expect(state.worldActors.value.map((person) => person.actorId)).toEqual(['new'])

    socket.get('auth.ok')?.({})
    await vi.advanceTimersByTimeAsync(300)
    expect(state.scene.value?.locationName).toBe('家')
  })

  it('切换模式后主动刷新可见的场景', async () => {
    api.chatScene.mockResolvedValueOnce({ scene: mockScene('家', 'old') })
      .mockResolvedValueOnce({ scene: mockScene('咖啡馆', 'new') })
    const state = scope.run(() => useWorldChatScene(() => ({ key: 'key', conversationId: 'chat' })))!
    await vi.advanceTimersByTimeAsync(0)
    await state.refresh()
    expect(state.scene.value?.locationName).toBe('咖啡馆')
  })

  it('切换服务器或账号时清空场景，忽略迟到的快照', async () => {
    const owner = ref('a')
    let resolveOld!: (result: { scene: ReturnType<typeof mockScene> }) => void
    api.chatScene.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve }))
      .mockResolvedValueOnce({ scene: mockScene('新账号场景', 'new') })
    const state = scope.run(() => useWorldChatScene(() => ({ key: owner.value, conversationId: 'same' })))!
    owner.value = 'b'
    expect(state.scene.value).toBeNull()
    await vi.advanceTimersByTimeAsync(0)
    expect(state.scene.value?.locationName).toBe('新账号场景')
    resolveOld({ scene: mockScene('旧账号场景', 'private') })
    await vi.advanceTimersByTimeAsync(0)
    expect(state.scene.value?.locationName).toBe('新账号场景')
  })

  it('老服务器保持 @ 候选，回来时重试新版入口并在卸载时拆除计时器', async () => {
    api.chatScene.mockRejectedValueOnce(new ApiError('NOT_FOUND', '', 404))
      .mockResolvedValueOnce({ scene: mockScene('升级后的场景', 'new') })
    api.sessionWorld.mockResolvedValue({ world: { id: 'world' } })
    api.mentions.mockResolvedValue({ candidates: mockScene('旧场景', 'legacy').people })
    const state = scope.run(() => useWorldChatScene(() => ({ key: 'key', conversationId: 'chat' })))!
    await vi.advanceTimersByTimeAsync(0)
    expect(state.scene.value).toBeNull()
    expect(state.worldId.value).toBe('world')
    expect(state.worldActors.value.some((person) => person.actorId === 'legacy')).toBe(true)

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await vi.advanceTimersByTimeAsync(46_000)
    expect(api.chatScene).toHaveBeenCalledTimes(1)
    expect(api.mentions).toHaveBeenCalledTimes(1)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(300)
    expect(state.scene.value?.locationName).toBe('升级后的场景')
    scope.stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.chatScene).toHaveBeenCalledTimes(2)
    expect(socket.size).toBe(0)
  })
})
