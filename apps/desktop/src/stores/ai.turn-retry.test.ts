import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { AiPersona, AiProvider, Message } from '@nenochat/shared'

const api = vi.hoisted(() => ({
  startGeneration: vi.fn(),
  retryGeneration: vi.fn(),
  checkSceneNote: vi.fn(),
  startSceneNote: vi.fn(),
  cancelGeneration: vi.fn(),
  findGeneration: vi.fn(),
  ensureSchedule: vi.fn(),
  replySuggestions: vi.fn(),
}))

const send = vi.hoisted(() => vi.fn())
const authState = vi.hoisted(() => ({ user: { id: 'u1' }, draftOwner: ['srv-1', 'u1'] }))

const conversationsState = vi.hoisted(() => ({
  byId: new Map([['c1', { id: 'c1', type: 'ai', aiPersonaId: 'p1' }]]),
}))

vi.mock('@/api/ai', () => ({ aiApi: api }))
vi.mock('@/stores/messages', () => ({ useMessagesStore: () => ({ send }) }))
vi.mock('@/stores/conversations', () => ({ useConversationsStore: () => conversationsState }))
vi.mock('@/stores/servers', () => ({ useServersStore: () => ({ currentId: 'srv-1' }) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => authState }))
vi.mock('@/platform/db', () => ({ hasLocalDb: () => false }))
vi.mock('@/db/dao/ai', () => ({
  listPersonas: vi.fn(),
  prunePersonas: vi.fn(),
  upsertPersona: vi.fn(),
}))

const { useAiStore } = await import('@/stores/ai')

function sentMessage(nonce: string): Message {
  const now = Date.now()
  return {
    id: 'm1',
    conversationId: 'c1',
    senderId: 'u1',
    senderType: 'user',
    type: 'text',
    content: '在吗',
    meta: null,
    replyToId: null,
    seq: 1,
    clientNonce: nonce,
    createdAt: now,
    updatedAt: now,
    localStatus: 'synced',
  } as unknown as Message
}

function prepareStore() {
  const store = useAiStore()
  store.personas = [{ id: 'p1', name: '小禾', providerId: 'prov-1' } as unknown as AiPersona]
  store.providers = [{ id: 'prov-1', isDefault: true } as unknown as AiProvider]
  return store
}

beforeEach(() => {
  setActivePinia(createPinia())
  authState.draftOwner = ['srv-1', 'u1']
  vi.clearAllMocks()
  api.ensureSchedule.mockResolvedValue({ schedule: null })
  api.findGeneration.mockResolvedValue({ generation: null })
  send.mockImplementation(async (options: { clientNonce: string }) => sentMessage(options.clientNonce))
})

/**
 * 回归：生成请求在退到后台时被系统掐断，服务端其实已经开跑。
 * 旧实现直接抛错，界面回填正文并提示发送失败，AI 那边照旧回复，用户再发一遍就回两遍。
 */
describe('生成请求失败时的回查与重发', () => {
  it('回查发现服务端已在生成时不再重发', async () => {
    api.startGeneration.mockRejectedValue(new Error('fetch failed'))
    api.findGeneration.mockResolvedValue({ generation: { id: 'g1', status: 'streaming', messageIds: [] } })

    const store = prepareStore()
    await expect(store.sendTurn('c1', '在吗')).resolves.toBeUndefined()

    expect(api.startGeneration).toHaveBeenCalledTimes(1)
    expect(store.isGenerating('c1')).toBe(true)
  })

  it('确认没开工时补发一次，服务端按 nonce 幂等不会多出一份', async () => {
    api.startGeneration.mockRejectedValueOnce(new Error('fetch failed')).mockResolvedValueOnce({
      generation: { generationId: 'g2', segments: 1 },
    })

    const store = prepareStore()
    await expect(store.sendTurn('c1', '在吗')).resolves.toBeUndefined()

    expect(api.startGeneration).toHaveBeenCalledTimes(2)
    // 两次都用同一个幂等键
    const nonces = api.startGeneration.mock.calls.map(
      (call) => (call[0] as { clientNonce: string }).clientNonce,
    )
    expect(new Set(nonces).size).toBe(1)
  })

  it('回查到的这一轮已经跑完时立刻收尾，不把「生成中」挂到看门狗超时', async () => {
    api.startGeneration.mockRejectedValue(new Error('fetch failed'))
    api.findGeneration.mockResolvedValue({ generation: { id: 'g3', status: 'done', messageIds: ['m2'] } })

    const store = prepareStore()
    await expect(store.sendTurn('c1', '在吗')).resolves.toBeUndefined()

    expect(store.isGenerating('c1')).toBe(false)
    expect(api.startGeneration).toHaveBeenCalledTimes(1)
  })

  it('两次都失败且查不到生成记录时抛错，让上层只提示生成失败', async () => {
    api.startGeneration.mockRejectedValue(new Error('fetch failed'))

    const store = prepareStore()
    await expect(store.sendTurn('c1', '在吗')).rejects.toThrow('fetch failed')
    expect(store.isGenerating('c1')).toBe(false)
  })
})

describe('场外说明的服务端兼容与安全重试', () => {
  it('旧服务端不接受场外说明时，不发正文也不降级为普通生成', async () => {
    const { ApiError } = await import('@/api/http')
    api.checkSceneNote.mockRejectedValueOnce(new ApiError('NOT_FOUND', 'missing', 404))
    const store = prepareStore()
    await expect(store.sendTurn('c1', '在吗', null, [], undefined, undefined, 'note-nonce', '慢一点'))
      .rejects.toThrow('请更新服务端')
    expect(send).not.toHaveBeenCalled()
    expect(api.startGeneration).not.toHaveBeenCalled()
    expect(api.startSceneNote).not.toHaveBeenCalled()
  })

  it('回执丢失只补发场外生成，正文只发送一次', async () => {
    api.checkSceneNote.mockResolvedValueOnce({ supported: true })
    api.startSceneNote.mockRejectedValueOnce(new Error('fetch failed'))
      .mockResolvedValueOnce({ generation: { generationId: 'g-note', segments: 1 } })
    const store = prepareStore()
    await store.sendTurn('c1', '在吗', null, [], undefined, undefined, 'note-nonce', '慢一点')
    expect(send).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(send.mock.calls)).not.toContain('慢一点')
    expect(api.startGeneration).not.toHaveBeenCalled()
    expect(api.startSceneNote).toHaveBeenCalledTimes(2)
    expect(api.startSceneNote.mock.calls[0]).toEqual(api.startSceneNote.mock.calls[1])
    expect(api.startSceneNote.mock.calls[0]?.[0]).toMatchObject({
      clientNonce: 'note-nonce', retryUserMessageId: 'm1', sceneNote: '慢一点',
    })
  })
})

describe('退到后台后的流式恢复', () => {
  const c1 = { generationId: 'g1', conversationId: 'c1' }

  async function begin() {
    api.startGeneration.mockRejectedValue(new Error('fetch failed'))
    api.findGeneration.mockResolvedValueOnce({ generation: { id: 'g1', status: 'streaming' } })
    const store = prepareStore()
    await store.sendTurn('c1', '在吗')
    return store
  }

  it('清掉可能已经落库的旧尾巴与待渲染增量，回查终态后停止生成', async () => {
    const store = await begin()
    store.applyServerDelta({ ...c1, index: 0, delta: '旧内容' })
    store.applyServerDelta({ ...c1, index: 0, delta: '尚未合帧' })
    store.discardServerStreamText()
    expect(store.streamTextOf('c1')).toBe('')
    expect(store.isGenerating('c1')).toBe(true)

    api.findGeneration.mockResolvedValueOnce({ generation: { id: 'g1', status: 'done' } })
    store.reconcileServerTurns()
    await vi.waitFor(() => expect(store.isGenerating('c1')).toBe(false))
    store.applyServerDelta({ ...c1, index: 0, delta: '迟到的旧内容' })
    expect(store.streamTextOf('c1')).toBe('')
    expect(api.startGeneration).toHaveBeenCalledTimes(1)
  })

  it('仍在生成时允许新段继续显示，忽略已落库段的迟到事件', async () => {
    const store = await begin()
    store.applyServerDelta({ ...c1, index: 0, delta: '第一段' })
    store.discardServerStreamText()
    api.findGeneration.mockResolvedValueOnce({ generation: { id: 'g1', status: 'streaming' } })
    store.reconcileServerTurns()
    store.applyServerDelta({ ...c1, index: 1, delta: '第二段' })
    store.applyServerSegment({ ...c1, index: 0, text: '第一段' })
    store.applyServerDelta({ ...c1, index: 0, delta: '第一段' })

    expect(store.streamTextOf('c1')).toBe('第二段')
    expect(store.isGenerating('c1')).toBe(true)
    store.applyServerDone(c1, true)
  })

  it('迟到的回查不会结束下一轮生成', async () => {
    const store = await begin()
    let complete!: (value: { generation: { id: string; status: string } }) => void
    api.findGeneration.mockReturnValueOnce(new Promise((resolve) => { complete = resolve }))
    store.reconcileServerTurns()
    store.applyServerDone(c1, true)
    api.findGeneration.mockResolvedValueOnce({ generation: { id: 'g2', status: 'streaming' } })
    await store.sendTurn('c1', '再聊聊')
    complete({ generation: { id: 'g1', status: 'done' } })
    await Promise.resolve()
    await Promise.resolve()
    expect(store.isGenerating('c1')).toBe(true)
    store.applyServerDone({ ...c1, generationId: 'g2' }, true)
  })
})


describe('已发消息的 AI 回复控制', () => {
  async function start() {
    api.startGeneration.mockResolvedValue({ generation: { generationId: 'g1' } })
    const store = prepareStore()
    await store.sendTurn('c1', '在吗')
    return { store, firstNonce: api.startGeneration.mock.calls[0]![0].clientNonce as string }
  }

  it('终态错误绑定原消息；重试只发生成请求，并隔离旧轮次迟到的错误', async () => {
    const { store, firstNonce } = await start()
    const failure = { conversationId: 'c1', generationId: 'g1', clientNonce: firstNonce, message: '上游不可用' }
    store.applyServerError(failure)
    expect(store.failedReplies.c1?.userMessageId).toBe('m1')
    api.retryGeneration.mockResolvedValue({ generation: { generationId: 'g2' } })
    await store.retryFailedReply('c1', 'wrong-id')
    expect(api.retryGeneration).not.toHaveBeenCalled()
    await store.retryFailedReply('c1', 'm1')
    expect(send).toHaveBeenCalledTimes(1)
    expect(api.startGeneration).toHaveBeenCalledTimes(1)
    expect(api.retryGeneration).toHaveBeenCalledTimes(1)
    expect(api.retryGeneration.mock.calls[0]![0]).toMatchObject({ retryUserMessageId: 'm1', content: '' })
    expect(api.retryGeneration.mock.calls[0]![0].clientNonce).not.toBe(firstNonce)
    store.applyServerError(failure)
    store.applyServerDelta({
      conversationId: 'c1', generationId: 'old-other-turn', clientNonce: 'earlier-nonce',
      index: 0, delta: '迟到的旧回复',
    })
    store.applyServerSegment({
      conversationId: 'c1', generationId: 'old-other-turn', clientNonce: 'earlier-nonce',
      index: 0, text: '迟到的旧分段',
    })
    expect(store.streaming.c1).toBeUndefined()
    expect(store.isGenerating('c1')).toBe(true)
    expect(store.failedReplies.c1).toBeUndefined()
  })

  it('停止提交正确的 nonce 后等服务端终态，取消不是失败或建议新回复', async () => {
    const { store, firstNonce } = await start()
    api.cancelGeneration.mockResolvedValue({ ok: true })
    await store.stopServerTurn('c1')
    await store.stopServerTurn('c1')
    expect(api.cancelGeneration).toHaveBeenCalledTimes(1)
    expect(api.cancelGeneration).toHaveBeenCalledWith('c1', firstNonce)
    expect(store.stopPending.c1).toBe(true)
    expect(store.isGenerating('c1')).toBe(true)
    store.applyServerDone({ conversationId: 'c1', generationId: 'g1', clientNonce: firstNonce, cancelled: true })
    expect(store.isGenerating('c1')).toBe(false)
    expect(store.stopPending.c1).toBeUndefined()
    expect(store.failedReplies.c1).toBeUndefined()
    expect(api.replySuggestions).not.toHaveBeenCalled()
  })

  it('停止已确认而启动请求随后失败时，不把用户停止当成回复失败', async () => {
    let failStart!: (error: Error) => void
    api.startGeneration.mockImplementationOnce(() => new Promise((_, reject) => { failStart = reject }))
    api.cancelGeneration.mockResolvedValue({ ok: true })
    const store = prepareStore()
    const running = store.sendTurn('c1', '在吗')
    await vi.waitFor(() => expect(api.startGeneration).toHaveBeenCalledTimes(1))
    await store.stopServerTurn('c1')
    failStart(new Error('连接中断'))
    await expect(running).resolves.toBeUndefined()
    expect(api.startGeneration).toHaveBeenCalledTimes(1)
    expect(store.stopPending.c1).toBeUndefined()
    expect(store.isGenerating('c1')).toBe(false)
    expect(store.failedReplies.c1).toBeUndefined()
  })

})
