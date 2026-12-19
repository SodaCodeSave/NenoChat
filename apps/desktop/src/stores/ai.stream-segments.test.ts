import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { Message } from '@nenochat/shared'

const api = vi.hoisted(() => ({
  startGeneration: vi.fn(),
  findGeneration: vi.fn(),
  ensureSchedule: vi.fn(),
  replySuggestions: vi.fn(),
}))

vi.mock('@/api/ai', () => ({ aiApi: api }))
vi.mock('@/stores/messages', () => ({ useMessagesStore: () => ({ send: vi.fn() }) }))
vi.mock('@/stores/conversations', () => ({
  useConversationsStore: () => ({ byId: new Map([['c1', { id: 'c1', type: 'ai' }]]) }),
}))
vi.mock('@/stores/servers', () => ({ useServersStore: () => ({ currentId: 'srv-1' }) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { id: 'u1' } }) }))
vi.mock('@/platform/db', () => ({ hasLocalDb: () => false }))
vi.mock('@/db/dao/ai', () => ({
  listPersonas: vi.fn(),
  prunePersonas: vi.fn(),
  upsertPersona: vi.fn(),
}))

const { useAiStore } = await import('@/stores/ai')

function textMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 'm-text',
    conversationId: 'c1',
    senderId: 'ai',
    senderType: 'ai',
    type: 'text',
    content: '第一段正文',
    meta: { ai: { generationId: 'g1', index: 0 } },
    seq: 2,
    aiGenerationId: 'g1',
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  } as unknown as Message
}

function readDisplay(store: ReturnType<typeof useAiStore>): string {
  return store.streamingDisplayText(store.streaming['c1'])
}

beforeEach(() => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

afterEach(() => {
  vi.useRealTimers()
})

/**
 * 分段回复在切段瞬间由 ai.segment 通知、其后才由 message.created 落正式消息。
 * 气泡必须一直有字，直到正式消息上屏才摘掉那一段。
 */
describe('分段流式气泡的占位交接', () => {
  function feed(store: ReturnType<typeof useAiStore>, generationId: string, delta: string, index = 1): void {
    store.applyServerDelta({ generationId, conversationId: 'c1', index, delta })
    vi.advanceTimersByTime(20)
  }

  it('切段时保留上一段文本，新一段增量继续接在后面', () => {
    const store = useAiStore()
    store.applyServerDelta({ generationId: 'g1', conversationId: 'c1', index: 0, delta: '第一段' })
    vi.advanceTimersByTime(20)
    expect(readDisplay(store)).toBe('第一段')

    store.applyServerSegment({ generationId: 'g1', conversationId: 'c1', index: 0, text: '第一段' })
    // 正式消息还没到，气泡内容不塌
    expect(readDisplay(store)).toBe('第一段')

    feed(store, 'g1', '第二段')
    expect(readDisplay(store)).toBe('第一段第二段')
  })

  it('正式文字消息上屏后只摘掉它对应的那一段，并标记为已流式展示', () => {
    const store = useAiStore()
    store.applyServerDelta({ generationId: 'g1', conversationId: 'c1', index: 0, delta: '第一段' })
    vi.advanceTimersByTime(20)
    store.applyServerSegment({ generationId: 'g1', conversationId: 'c1', index: 0, text: '第一段' })
    feed(store, 'g1', '第二段')

    store.applySegmentDelivered('c1', textMessage())
    expect(readDisplay(store)).toBe('第二段')
    expect(store.consumeStreamedMessage('m-text')).toBe(true)
    // 只判定一次：列表重渲染不该再把它当新到消息重播入场
    expect(store.consumeStreamedMessage('m-text')).toBe(false)
  })

  it('没有经过流式气泡的段落不标记为已流式展示', () => {
    const store = useAiStore()
    store.applySegmentDelivered('c1', textMessage())
    expect(store.consumeStreamedMessage('m-text')).toBe(false)
  })

  it('其他生成、语音图片段与非文字消息不动占位', () => {
    const store = useAiStore()
    store.applyServerDelta({ generationId: 'g1', conversationId: 'c1', index: 0, delta: '第一段' })
    vi.advanceTimersByTime(20)
    store.applyServerSegment({ generationId: 'g1', conversationId: 'c1', index: 0, text: '第一段' })

    store.applySegmentDelivered('c1', textMessage({ aiGenerationId: 'g2', meta: { ai: { generationId: 'g2', index: 0 } } }))
    store.applySegmentDelivered('c1', textMessage({ type: 'voice' }))
    store.applySegmentDelivered('c2', textMessage())
    expect(readDisplay(store)).toBe('第一段')

    store.applySegmentDelivered('c1', textMessage())
    expect(readDisplay(store)).toBe('')
  })

  it('收尾与换代都会丢弃残留占位', () => {
    const store = useAiStore()
    store.applyServerDelta({ generationId: 'g1', conversationId: 'c1', index: 0, delta: '第一段' })
    vi.advanceTimersByTime(20)
    store.applyServerSegment({ generationId: 'g1', conversationId: 'c1', index: 0, text: '第一段' })
    expect(readDisplay(store)).toBe('第一段')

    store.applyServerDone({ generationId: 'g1', conversationId: 'c1' })
    expect(store.streaming['c1']).toBeUndefined()

    store.applyServerDelta({ generationId: 'g2', conversationId: 'c1', index: 0, delta: '新一轮' })
    vi.advanceTimersByTime(20)
    store.applyServerDelta({ generationId: 'g3', conversationId: 'c1', index: 0, delta: '换代' })
    expect(readDisplay(store)).toBe('换代')
  })
})
