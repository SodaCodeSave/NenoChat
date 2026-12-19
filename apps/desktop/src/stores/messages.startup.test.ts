import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { Message } from '@nenochat/shared'
import { syncFromServer } from '@/app/workspace'
import { useMessagesStore } from '@/stores/messages'

const mocks = vi.hoisted(() => ({
  page: vi.fn(),
  localPage: vi.fn(),
  upsert: vi.fn(),
  refresh: vi.fn(async () => undefined),
  hasLocalDb: vi.fn(() => true),
  ordered: Array.from({ length: 10 }, (_, i) => ({ id: `c${i + 1}` })),
}))

vi.mock('@/api/endpoints', () => ({ messageApi: { page: mocks.page } }))
vi.mock('@/platform/db', () => ({ hasLocalDb: mocks.hasLocalDb }))
vi.mock('@/db/dao/messages', () => ({
  confirmPending: vi.fn(),
  deleteByNonce: vi.fn(),
  deleteConversationMessages: vi.fn(),
  insertPending: vi.fn(),
  listMessages: mocks.localPage,
  markFailed: vi.fn(),
  upsertMessage: vi.fn(),
  upsertMessagesBatched: mocks.upsert,
}))
vi.mock('@/realtime/ws-client', () => ({
  wsClient: { isOnline: () => false, request: vi.fn() },
}))
vi.mock('@/stores/servers', () => ({ useServersStore: () => ({ currentId: 'srv' }) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { id: 'u1' } }) }))
vi.mock('@/stores/conversations', () => ({
  useConversationsStore: () => ({ refresh: mocks.refresh, ordered: mocks.ordered }),
}))
vi.mock('@/stores/ai', () => ({ useAiStore: () => ({ load: vi.fn(async () => undefined) }) }))
vi.mock('@/stores/contacts', () => ({
  useContactsStore: () => ({ load: vi.fn(async () => undefined) }),
}))
vi.mock('@/stores/sync', () => ({ useSyncStore: () => ({ connect: vi.fn(async () => undefined) }) }))
vi.mock('@/platform/file-cache', () => ({ initFileCache: vi.fn() }))
vi.mock('@/stores/system-notifications', () => ({ useSystemNotificationsStore: vi.fn() }))

const empty = { messages: [], hasMore: false }
function message(id: string): Message {
  return {
    id, conversationId: 'c1', senderId: 'u1', senderType: 'user', type: 'text',
    content: id, meta: null, replyToId: null, seq: 1, clientNonce: null,
    createdAt: 0, updatedAt: 0, localStatus: 'synced',
  } as unknown as Message
}

function pendingPage() {
  let resolve!: (page: { messages: Message[]; hasMore: boolean }) => void
  const promise = new Promise<Parameters<typeof resolve>[0]>((done) => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  mocks.hasLocalDb.mockReturnValue(true)
  mocks.localPage.mockReset().mockResolvedValue(empty)
  mocks.page.mockReset().mockResolvedValue(empty)
  mocks.upsert.mockReset().mockResolvedValue(undefined)
})
afterEach(() => { setActivePinia(undefined) })

describe('消息按需加载', () => {
  it('启动/重连只刷新十个会话的摘要，首页不加载历史，进入一个会话才读取一页', async () => {
    const store = useMessagesStore()
    syncFromServer()
    // 让 refresh 后续任务执行，旧实现此时已经发起预加载。
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(mocks.localPage).not.toHaveBeenCalled()
    expect(mocks.page).not.toHaveBeenCalled()
    expect(Object.keys(store.buckets)).toEqual([])

    await store.loadInitial('c7')
    expect(mocks.localPage).toHaveBeenCalledExactlyOnceWith('srv', { conversationId: 'c7', limit: 50 })
    expect(mocks.page).toHaveBeenCalledExactlyOnceWith('c7', { limit: 50 })
    expect(Object.keys(store.buckets)).toEqual(['c7'])
  })

  it('等待远端时已显示 SQLite 里的最近消息，两个初载并发也只各读取一次', async () => {
    const store = useMessagesStore()
    const preview = computed(() => store.lastMessageOf('c1'))
    expect(preview.value).toBeNull()
    const remote = pendingPage()
    mocks.localPage.mockResolvedValue({ messages: [message('cached')], hasMore: true })
    mocks.page.mockReturnValue(remote.promise)
    const first = store.loadInitial('c1')
    const second = store.loadInitial('c1')
    await nextTick()
    expect(preview.value?.content).toBe('cached')
    expect(store.buckets.c1?.loaded).toBe(false)
    expect(mocks.localPage).toHaveBeenCalledOnce()
    expect(mocks.page).toHaveBeenCalledOnce()
    remote.resolve(empty)
    await Promise.all([first, second])
    expect(store.buckets.c1?.loaded).toBe(true)
  })

  it('强制重读等待初载后执行，不把旧读盘当作新状态', async () => {
    const store = useMessagesStore()
    const remote = pendingPage()
    mocks.page.mockReturnValueOnce(remote.promise)
    const first = store.loadInitial('c1')
    const forced = store.loadInitial('c1', { force: true })
    await nextTick()
    expect(mocks.page).toHaveBeenCalledOnce()
    remote.resolve(empty)
    await Promise.all([first, forced])
    expect(mocks.page).toHaveBeenCalledTimes(2)
  })

  it('切服/登出清空 store 后，旧请求即使返回也不覆盖新会话或回写本地', async () => {
    const store = useMessagesStore()
    const old = pendingPage()
    const fresh = pendingPage()
    mocks.page.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise)
    const first = store.loadInitial('c1')
    await nextTick()
    store.reset()
    const second = store.loadInitial('c1')
    await nextTick()
    old.resolve({ messages: [message('stale')], hasMore: false })
    await first
    expect(store.messagesOf('c1')).toEqual([])
    expect(mocks.upsert).not.toHaveBeenCalled()
    expect(store.buckets.c1?.loading).toBe(true)
    fresh.resolve({ messages: [message('new')], hasMore: false })
    await second
    expect(store.lastMessageOf('c1')?.id).toBe('new')
    expect(mocks.upsert).toHaveBeenCalledOnce()
  })
})
