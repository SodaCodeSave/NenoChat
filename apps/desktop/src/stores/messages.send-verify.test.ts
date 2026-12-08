import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { Message } from '@nenochat/shared'

const mocks = vi.hoisted(() => ({
  page: vi.fn(),
  send: vi.fn(),
  byNonce: vi.fn(),
  confirmPending: vi.fn(),
  deleteByNonce: vi.fn(),
  insertPending: vi.fn(),
  markFailed: vi.fn(),
  enqueue: vi.fn(),
  request: vi.fn(),
  online: vi.fn(() => true),
}))

vi.mock('@/api/endpoints', () => ({
  messageApi: { page: mocks.page, send: mocks.send, byNonce: mocks.byNonce },
}))

vi.mock('@/db/dao/messages', () => ({
  confirmPending: mocks.confirmPending,
  deleteByNonce: mocks.deleteByNonce,
  deleteConversationMessages: vi.fn(),
  insertPending: mocks.insertPending,
  listMessages: vi.fn(async () => ({ messages: [], hasMore: false })),
  markFailed: mocks.markFailed,
  upsertMessage: vi.fn(),
  upsertMessagesBatched: vi.fn(),
}))

vi.mock('@/db/dao/sync', () => ({
  bumpOutboxAttempt: vi.fn(),
  enqueue: mocks.enqueue,
  listOutbox: vi.fn(async () => []),
  removeOutbox: vi.fn(),
}))

vi.mock('@/platform/db', () => ({ hasLocalDb: () => true }))

vi.mock('@/realtime/ws-client', () => ({
  wsClient: { isOnline: mocks.online, request: mocks.request },
}))

vi.mock('@/stores/servers', () => ({
  useServersStore: () => ({ currentId: 'srv-1' }),
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ user: { id: 'u1' } }),
}))

const { useMessagesStore } = await import('@/stores/messages')
const { ApiError } = await import('@/api/http')

function confirmedMessage(nonce: string): Message {
  const now = Date.now()
  return {
    id: 'm-server',
    conversationId: 'c1',
    senderId: 'u1',
    senderType: 'user',
    type: 'text',
    content: '在吗',
    meta: null,
    replyToId: null,
    seq: 7,
    clientNonce: nonce,
    createdAt: now,
    updatedAt: now,
    localStatus: 'synced',
  } as unknown as Message
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  mocks.online.mockReturnValue(true)
  mocks.byNonce.mockResolvedValue({ message: null })
})

/**
 * 回归：退到后台时 WS 超时会在回前台那一刻才触发，服务端其实早已落库。
 * 旧实现直接判失败并把正文回填输入框，用户重发就变成两遍。
 */
describe('发送超时先回查再判失败', () => {
  it('请求超时但服务端已有同 nonce 消息时，按成功处理', async () => {
    mocks.request.mockRejectedValue(new Error('请求超时'))
    mocks.byNonce.mockResolvedValue({ message: confirmedMessage('nonce-hit') })

    const store = useMessagesStore()
    const sent = await store.send({
      conversationId: 'c1',
      content: '在吗',
      clientNonce: 'nonce-hit',
      composerSend: true,
    })

    expect(sent.id).toBe('m-server')
    expect(mocks.byNonce).toHaveBeenCalledWith('c1', 'nonce-hit')
    expect(mocks.markFailed).not.toHaveBeenCalled()
    expect(store.messagesOf('c1').map((m) => m.id)).toEqual(['m-server'])
    expect(store.messagesOf('c1')[0]?.localStatus).toBe('synced')
  })

  it('回查也查不到时才撤掉乐观行并抛错', async () => {
    mocks.request.mockRejectedValue(new Error('请求超时'))
    mocks.byNonce.mockResolvedValue({ message: null })

    const store = useMessagesStore()

    await expect(
      store.send({ conversationId: 'c1', content: '在吗', clientNonce: 'nonce-miss', composerSend: true }),
    ).rejects.toThrow('请求超时')
    expect(store.messagesOf('c1')).toHaveLength(0)
    expect(mocks.deleteByNonce).toHaveBeenCalled()
  })

  it('业务错误不浪费一次回查，直接判失败', async () => {
    mocks.request.mockRejectedValue(new ApiError('VALIDATION', '消息内容不能为空', 400))

    const store = useMessagesStore()

    await expect(
      store.send({ conversationId: 'c1', content: '在吗', clientNonce: 'nonce-bad', composerSend: true }),
    ).rejects.toThrow('消息内容不能为空')
    expect(mocks.byNonce).not.toHaveBeenCalled()
  })

  it('回查本身失败（离线）按原语义落入 outbox 重试', async () => {
    mocks.request.mockRejectedValue(new Error('连接已断开'))
    mocks.byNonce.mockRejectedValue(new Error('fetch failed'))

    const store = useMessagesStore()

    await expect(
      store.send({ conversationId: 'c1', content: '在吗', clientNonce: 'nonce-offline' }),
    ).rejects.toThrow('连接已断开')
    expect(mocks.enqueue).toHaveBeenCalledTimes(1)
  })
})
