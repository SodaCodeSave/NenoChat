import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { Message } from '@nenochat/shared'

const mocks = vi.hoisted(() => ({
  page: vi.fn(),
  listMessages: vi.fn(),
  upsertMessagesBatched: vi.fn(),
  hasLocalDb: vi.fn(() => true),
}))

vi.mock('@/api/endpoints', () => ({
  messageApi: { page: mocks.page },
}))

vi.mock('@/db/dao/messages', () => ({
  confirmPending: vi.fn(),
  deleteByNonce: vi.fn(),
  deleteConversationMessages: vi.fn(),
  insertPending: vi.fn(),
  listMessages: mocks.listMessages,
  markFailed: vi.fn(),
  upsertMessage: vi.fn(),
  upsertMessagesBatched: mocks.upsertMessagesBatched,
}))

vi.mock('@/db/dao/sync', () => ({
  bumpOutboxAttempt: vi.fn(),
  enqueue: vi.fn(),
  listOutbox: vi.fn(async () => []),
  removeOutbox: vi.fn(),
}))

vi.mock('@/platform/db', () => ({ hasLocalDb: mocks.hasLocalDb }))

vi.mock('@/realtime/ws-client', () => ({
  wsClient: { isOnline: () => false, request: vi.fn() },
}))

vi.mock('@/stores/servers', () => ({
  useServersStore: () => ({ currentId: 'srv-1' }),
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ user: { id: 'u1' } }),
}))

const { useMessagesStore } = await import('@/stores/messages')

function makeMessage(id: string, seq: number, content: string): Message {
  const now = Date.now()
  return {
    id,
    conversationId: 'c1',
    senderId: 'u1',
    senderType: 'user',
    type: 'text',
    content,
    meta: null,
    replyToId: null,
    seq,
    clientNonce: null,
    createdAt: now,
    updatedAt: now,
    localStatus: 'synced',
  } as unknown as Message
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  mocks.hasLocalDb.mockReturnValue(true)
  mocks.upsertMessagesBatched.mockResolvedValue(undefined)
})

/**
 * 回归：离线打开会话时远端分页必然失败，
 * 旧实现把整段 await 抛出去，本地镜像明明已经读到却被异常打断。
 */
describe('离线读取消息', () => {
  it('远端拉取失败时保留本地镜像且不抛错', async () => {
    mocks.listMessages.mockResolvedValue({ messages: [makeMessage('m1', 1, '本地历史')], hasMore: true })
    mocks.page.mockRejectedValue(new Error('fetch failed'))

    const store = useMessagesStore()
    await expect(store.loadInitial('c1')).resolves.toBeUndefined()

    expect(store.messagesOf('c1').map((m) => m.id)).toEqual(['m1'])
    expect(store.buckets.c1?.loaded).toBe(true)
    expect(store.buckets.c1?.loading).toBe(false)
    expect(store.buckets.c1?.hasMoreOlder).toBe(true)
  })

  it('加载更早历史失败时不打断滚动加载', async () => {
    mocks.listMessages.mockResolvedValue({ messages: [makeMessage('m5', 5, '最新')], hasMore: true })
    mocks.page.mockRejectedValue(new Error('fetch failed'))

    const store = useMessagesStore()
    await store.loadInitial('c1')
    await expect(store.loadOlder('c1')).resolves.toBeUndefined()

    expect(store.messagesOf('c1').map((m) => m.id)).toEqual(['m5'])
    expect(store.buckets.c1?.loading).toBe(false)
  })

  it('没有本地库时保持原语义，远端失败仍然抛错', async () => {
    mocks.hasLocalDb.mockReturnValue(false)
    mocks.page.mockRejectedValue(new Error('fetch failed'))

    const store = useMessagesStore()
    await expect(store.loadInitial('c1')).rejects.toThrow('fetch failed')
  })
})
