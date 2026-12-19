import { expect, it, vi } from 'vitest'
import { search } from '../../../../server/src/services/search-service'
const { all, mapMessage } = vi.hoisted(() => ({ all: vi.fn(), mapMessage: vi.fn((row: { seq: number }) => ({ seq: row.seq })) }))
vi.mock('../../../../server/src/db', () => ({ all }))
vi.mock('../../../../server/src/db/repo/messages', () => ({ mapMessage }))
vi.mock('../../../../server/src/db/repo/conversations', () => ({}))
vi.mock('../../../../server/src/db/repo/users', () => ({}))
it('会话搜索以序号游标取下一页并只在确有更多时返回游标', async () => {
  all.mockResolvedValueOnce([{ seq: 9 }, { seq: 8 }, { seq: 7 }]).mockResolvedValueOnce([{ seq: 7 }])
  const db = {} as Parameters<typeof search>[0]
  const base = { q: '词', scope: 'messages' as const, conversationId: 'chat', limit: 2 }
  const first = await search(db, 'user', base)
  expect(first.messages.map((hit) => hit.message.seq)).toEqual([9, 8])
  expect(first.nextBeforeSeq).toBe(8)
  const second = await search(db, 'user', { ...base, beforeSeq: 8 })
  expect(second.nextBeforeSeq).toBeNull()
  expect(second.messages.map((hit) => hit.message.seq)).toEqual([7])
  expect(all.mock.calls[1]?.[1]).toContain('m.seq < ?')
  expect(all.mock.calls[1]?.[1]).toContain('ORDER BY m.seq DESC')
  expect(all.mock.calls[1]?.[2]).toEqual(['user', '%词%', 'chat', 8, 3])
})
