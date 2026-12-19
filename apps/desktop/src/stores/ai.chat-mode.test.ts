import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { ChatMode } from '@nenochat/shared'

const serverState = vi.hoisted(() => ({ currentId: 'srv-a' as string | null }))

const api = vi.hoisted(() => ({
  providers: vi.fn(),
  personas: vi.fn(),
  settings: vi.fn(),
  sessions: vi.fn(),
  setChatMode: vi.fn(),
}))

const dao = vi.hoisted(() => ({
  listPersonas: vi.fn(),
  upsertPersona: vi.fn(),
  prunePersonas: vi.fn(),
}))

vi.mock('@/api/ai', () => ({ aiApi: api }))
vi.mock('@/db/dao/ai', () => ({
  listPersonas: dao.listPersonas,
  upsertPersona: dao.upsertPersona,
  prunePersonas: dao.prunePersonas,
}))
vi.mock('@/platform/db', () => ({ hasLocalDb: () => false }))
vi.mock('@/stores/servers', () => ({ useServersStore: () => serverState }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({}) }))
vi.mock('@/stores/messages', () => ({ useMessagesStore: () => ({}) }))
vi.mock('@/stores/conversations', () => ({ useConversationsStore: () => ({ byId: new Map() }) }))

import { useAiStore } from '@/stores/ai'

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  api.providers.mockResolvedValue({ providers: [] })
  api.personas.mockResolvedValue({ personas: [] })
  api.settings.mockResolvedValue({ settings: { relationshipEnabled: true } })
})

describe('会话对话模式', () => {
  it('还没拉到时按日常处理，与老会话行为一致', () => {
    const store = useAiStore()
    expect(store.chatModeOf('c1')).toBe(ChatMode.Daily)
  })

  it('load 把服务端下发的模式写进本地镜像', async () => {
    api.sessions.mockResolvedValue({
      sessions: [{ conversationId: 'c1', chatMode: ChatMode.Roleplay }],
    })
    const store = useAiStore()
    await store.load()
    expect(store.chatModeOf('c1')).toBe(ChatMode.Roleplay)
    expect(store.chatModeOf('c2')).toBe(ChatMode.Daily)
  })

  it('老服务端没有这个接口时退化为日常，不阻断整体加载', async () => {
    api.sessions.mockRejectedValue(new Error('404 Not Found'))
    const store = useAiStore()
    await store.load()
    expect(store.loaded).toBe(true)
    expect(store.chatModeOf('c1')).toBe(ChatMode.Daily)
  })

  it('切换先本地生效再请求服务端', async () => {
    api.setChatMode.mockResolvedValue({ conversationId: 'c1', chatMode: ChatMode.Roleplay })
    const store = useAiStore()
    const pending = store.setChatMode('c1', ChatMode.Roleplay)
    // 同步就改，界面不等网络
    expect(store.chatModeOf('c1')).toBe(ChatMode.Roleplay)
    await pending
    expect(api.setChatMode).toHaveBeenCalledWith('c1', ChatMode.Roleplay)
  })

  it('切换成功后同步被分开的会话模式', async () => {
    api.sessions.mockResolvedValue({ sessions: [{ conversationId: 'c2', chatMode: ChatMode.Roleplay }] })
    api.setChatMode.mockResolvedValue({ conversationId: 'c1', chatMode: ChatMode.Roleplay, sessions: [
      { conversationId: 'c1', chatMode: ChatMode.Roleplay }, { conversationId: 'c2', chatMode: ChatMode.Daily },
    ] })
    const store = useAiStore()
    await store.refreshChatModes(() => true)
    await store.setChatMode('c1', ChatMode.Roleplay)
    expect(store.chatModeOf('c2')).toBe(ChatMode.Daily)
  })

  it('请求失败时回滚，不留下一个假的「已切换」', async () => {
    api.setChatMode.mockRejectedValue(new Error('网络错误'))
    const store = useAiStore()
    await expect(store.setChatMode('c1', ChatMode.Roleplay)).rejects.toThrow('网络错误')
    expect(store.chatModeOf('c1')).toBe(ChatMode.Daily)
  })

  it('同模式重复切换不发请求', async () => {
    const store = useAiStore()
    await store.setChatMode('c1', ChatMode.Daily)
    expect(api.setChatMode).not.toHaveBeenCalled()
  })
})
