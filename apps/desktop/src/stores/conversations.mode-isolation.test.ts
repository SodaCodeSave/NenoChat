// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { ConversationSummary } from '@/api/endpoints'

const assistantIds = vi.hoisted(() => new Set<string>())

vi.mock('@/api/endpoints', () => ({
  settingsApi: { update: vi.fn() },
  conversationApi: { list: vi.fn(), pin: vi.fn(), deleteForMe: vi.fn() },
  messageApi: { markRead: vi.fn() },
}))
vi.mock('@/platform/db', () => ({ hasLocalDb: () => false }))
vi.mock('@/db/dao/conversations', () => ({
  listConversations: vi.fn(),
  listLastMessageSummaries: vi.fn(),
  applyConversationSummaries: vi.fn(),
  patchConversationUnread: vi.fn(),
  upsertConversation: vi.fn(),
  deleteConversation: vi.fn(),
}))
vi.mock('@/stores/servers', () => ({ useServersStore: () => ({ currentId: 'srv-1' }) }))
vi.mock('@/stores/ai', () => ({ useAiStore: () => ({ assistantPersonaIds: assistantIds }) }))

import { useConversationsStore } from '@/stores/conversations'
import { useUiStore } from '@/stores/ui'

function conv(id: string, patch: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    id,
    type: 'ai',
    name: id,
    messageCount: 0,
    createdAt: 0,
    updatedAt: 1000,
    unreadCount: 0,
    ...patch,
  } as ConversationSummary
}

/**
 * 两种模式互不串台：通用助手（关闭角色扮演后的独立智能体）的会话
 * 不该出现在角色扮演列表里，角色会话也不该出现在 Agent 模式列表里。
 */
describe('会话列表的模式隔离', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    assistantIds.clear()
    assistantIds.add('assistant-1')
    useUiStore().roleplayEnabled = true
  })

  it('角色扮演模式只显示角色会话，隐藏通用助手的「新对话」', () => {
    const store = useConversationsStore()
    store.upsertLocal(conv('assistant-chat', { name: '新对话', aiPersonaId: 'assistant-1' }))
    store.upsertLocal(conv('role-chat', { name: '酒保', aiPersonaId: 'persona-1' }))
    store.upsertLocal(conv('direct-1', { type: 'direct', partnerName: '张三' }))

    expect(store.ordered.map((item) => item.id)).toEqual(['role-chat', 'direct-1'])
    expect(store.visible.map((item) => item.id)).toEqual(['role-chat', 'direct-1'])
    expect(store.isVisible(store.byId.get('assistant-chat')!)).toBe(false)
  })

  it('Agent 模式只显示通用助手会话，角色会话不再出现', () => {
    const store = useConversationsStore()
    store.upsertLocal(conv('assistant-chat', { name: '新对话', aiPersonaId: 'assistant-1' }))
    store.upsertLocal(conv('role-chat', { name: '酒保', aiPersonaId: 'persona-1' }))
    store.upsertLocal(conv('direct-1', { type: 'direct', partnerName: '张三' }))
    useUiStore().roleplayEnabled = false

    expect(store.ordered.map((item) => item.id)).toEqual(['assistant-chat', 'direct-1'])
    expect(store.isVisible(store.byId.get('role-chat')!)).toBe(false)
  })

  it('未读汇总只算当前模式可见的会话', () => {
    const store = useConversationsStore()
    store.upsertLocal(conv('assistant-chat', { aiPersonaId: 'assistant-1', unreadCount: 3 }))
    store.upsertLocal(conv('role-chat', { aiPersonaId: 'persona-1', unreadCount: 2 }))

    expect(store.totalUnread).toBe(2)
    useUiStore().roleplayEnabled = false
    expect(store.totalUnread).toBe(3)
  })
})
