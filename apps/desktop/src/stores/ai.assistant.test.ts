// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { AiPersona, AiProvider, Message } from '@nenochat/shared'

const api = vi.hoisted(() => ({
  providers: vi.fn(),
  personas: vi.fn(),
  settings: vi.fn(),
  sessions: vi.fn(),
  ensureSchedule: vi.fn(),
  startGeneration: vi.fn(),
  findGeneration: vi.fn(),
  replySuggestions: vi.fn(),
}))

const send = vi.hoisted(() => vi.fn())
const conversationsState = vi.hoisted(() => ({
  byId: new Map<string, { id: string; type: string; aiPersonaId: string }>(),
}))

vi.mock('@/api/ai', () => ({ aiApi: api }))
vi.mock('@/db/dao/ai', () => ({
  listPersonas: vi.fn(),
  prunePersonas: vi.fn(),
  upsertPersona: vi.fn(),
}))
vi.mock('@/platform/db', () => ({ hasLocalDb: () => false }))
vi.mock('@/stores/servers', () => ({ useServersStore: () => ({ currentId: 'srv-a' }) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { id: 'u1' } }) }))
vi.mock('@/stores/messages', () => ({ useMessagesStore: () => ({ send }) }))
vi.mock('@/stores/conversations', () => ({ useConversationsStore: () => conversationsState }))

const { useAiStore } = await import('@/stores/ai')

function assistantPersona(): AiPersona {
  return {
    id: 'assistant-1',
    name: 'Neno',
    providerId: 'prov-1',
    isAssistant: true,
    isSystem: false,
    systemPrompt: '',
    replyStyle: 'chatty',
    interests: [],
    tags: [],
    alternateGreetings: [],
    proactive: { enabled: false, minIdleHours: 0, maxPerDay: 0 },
    proactiveMode: 'global',
    inContacts: false,
    defaultChatMode: 'daily',
  } as unknown as AiPersona
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  conversationsState.byId = new Map()
  api.providers.mockResolvedValue({ providers: [] })
  api.personas.mockResolvedValue({ personas: [] })
  api.sessions.mockResolvedValue({ sessions: [] })
  api.settings.mockResolvedValue({ settings: { relationshipEnabled: true } })
  api.ensureSchedule.mockResolvedValue({ schedule: null })
  api.findGeneration.mockResolvedValue({ generation: null })
  api.startGeneration.mockResolvedValue({ generation: { generationId: 'g1', segments: 1 } })
  send.mockImplementation(async (options: { clientNonce: string; conversationId: string }) => {
    const now = Date.now()
    return {
      id: 'm1',
      conversationId: options.conversationId,
      senderId: 'u1',
      senderType: 'user',
      type: 'text',
      content: '在吗',
      meta: null,
      replyToId: null,
      seq: 1,
      clientNonce: options.clientNonce,
      createdAt: now,
      updatedAt: now,
      localStatus: 'synced',
    } as unknown as Message
  })
})

describe('通用助手（Agent 模式）', () => {
  it('通用助手不进角色选择列表，只用于会话解析与模式过滤', () => {
    const store = useAiStore()
    store.personas = [
      assistantPersona(),
      { id: 'persona-1', name: '酒保', isAssistant: false, isSystem: false } as unknown as AiPersona,
      { id: 'system-1', name: '内置助手', isAssistant: false, isSystem: true } as unknown as AiPersona,
    ]
    expect(store.assistantPersonaIds.has('assistant-1')).toBe(true)
    expect(store.userPersonas.map((item) => item.id)).toEqual(['persona-1'])
  })

  it('本地角色表还没有通用助手时，会强制重拉角色列表再解析', async () => {
    conversationsState.byId.set('c1', { id: 'c1', type: 'ai', aiPersonaId: 'assistant-1' })
    api.personas.mockResolvedValue({ personas: [assistantPersona()] })

    const store = useAiStore()
    expect(store.personaOf('c1')).toBeNull()

    const persona = await store.resolvePersona('c1')
    expect(persona?.id).toBe('assistant-1')
    expect(api.personas).toHaveBeenCalled()
  })

  it('通用助手没有角色日程：ensureSchedule 直接返回 null，不发请求', async () => {
    const store = useAiStore()
    store.personas = [assistantPersona()]
    await expect(store.ensureSchedule('assistant-1')).resolves.toBeNull()
    expect(api.ensureSchedule).not.toHaveBeenCalled()
  })

  it('通用助手发消息不触发日程准备，正常走服务端生成', async () => {
    conversationsState.byId.set('c1', { id: 'c1', type: 'ai', aiPersonaId: 'assistant-1' })
    const store = useAiStore()
    store.personas = [assistantPersona()]
    store.providers = [{ id: 'prov-1', isDefault: true } as unknown as AiProvider]

    await store.sendTurn('c1', '在吗')

    expect(api.ensureSchedule).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledTimes(1)
    expect(api.startGeneration).toHaveBeenCalledTimes(1)
  })
})
