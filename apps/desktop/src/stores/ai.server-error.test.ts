import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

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

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

describe('流式生成错误', () => {
  it('保留上游状态码与响应片段供前端解释', () => {
    const store = useAiStore()
    store.applyServerError({
      generationId: 'g1',
      conversationId: 'c1',
      code: 'UPSTREAM_AI_ERROR',
      message: '上游返回 429',
      upstreamStatus: 429,
      details: 'rate limit exceeded',
    })

    expect(store.lastError).toMatchObject({
      code: 'UPSTREAM_AI_ERROR',
      message: '上游返回 429',
      upstreamStatus: 429,
      details: 'rate limit exceeded',
    })
  })

  it('缺少上游字段时兜底为上游错误码', () => {
    const store = useAiStore()
    store.applyServerError({ generationId: 'g1', conversationId: 'c1', message: '生成中断' })

    expect(store.lastError).toMatchObject({ code: 'UPSTREAM_AI_ERROR', message: '生成中断' })
  })

  it('错误落地后生成标记结束', () => {
    const store = useAiStore()
    store.generating['c1'] = true
    store.applyServerError({ generationId: 'g1', conversationId: 'c1', message: '上游返回 401' })

    expect(store.generating['c1']).toBe(false)
  })
})
