import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { AiPersona, AiProvider, Message } from '@nenochat/shared'

const api = vi.hoisted(() => ({
  startGeneration: vi.fn(),
  findGeneration: vi.fn(),
  ensureSchedule: vi.fn(),
  replySuggestions: vi.fn(),
}))

const send = vi.hoisted(() => vi.fn())

const conversationsState = vi.hoisted(() => ({
  byId: new Map([['c1', { id: 'c1', type: 'ai', aiPersonaId: 'p1' }]]),
}))

vi.mock('@/api/ai', () => ({ aiApi: api }))
vi.mock('@/stores/messages', () => ({ useMessagesStore: () => ({ send }) }))
vi.mock('@/stores/conversations', () => ({ useConversationsStore: () => conversationsState }))
vi.mock('@/stores/servers', () => ({ useServersStore: () => ({ currentId: 'srv-1' }) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { id: 'u1' } }) }))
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
