// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const remove = vi.fn(async (_worldId: string) => ({ ok: true, unboundSessions: 2 }))

vi.mock('@/api/world', () => ({
  worldApi: { remove: (worldId: string) => remove(worldId) },
}))

const { useWorldStore } = await import('@/stores/world')

const world = (id: string, name: string) => ({
  id,
  ownerId: 'u1',
  name,
  templateId: 't1',
  tz: 'Asia/Shanghai',
  currency: '¥',
  createdAt: 1,
})

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  remove.mockClear()
  remove.mockResolvedValue({ ok: true, unboundSessions: 2 })
})

describe('删除世界后的本地状态', () => {
  it('从列表移除，并清掉这个世界的全部缓存', async () => {
    const store = useWorldStore()
    store.worlds = [world('w1', '河岸小镇'), world('w2', '另一个城')]
    store.maps = { w1: {} as never }
    store.inventory = { w1: [] }
    store.transactions = { w1: [] }
    store.jobs = { w1: [] }
    store.schedule = { w1: [] }
    store.sessions = { w1: [] }
    store.sessionWorld = { c1: 'w1', c2: 'w2' }

    const unbound = await store.deleteWorld('w1')

    expect(unbound).toBe(2)
    expect(remove).toHaveBeenCalledWith('w1')
    expect(store.worlds.map((row) => row.id)).toEqual(['w2'])
    expect(store.maps.w1).toBeUndefined()
    expect(store.inventory.w1).toBeUndefined()
    expect(store.transactions.w1).toBeUndefined()
    expect(store.jobs.w1).toBeUndefined()
    expect(store.schedule.w1).toBeUndefined()
    expect(store.sessions.w1).toBeUndefined()
    expect(store.sessionWorld.c1).toBeNull()
    expect(store.sessionWorld.c2).toBe('w2')
  })

  it('失败时返回 null，不动缓存', async () => {
    remove.mockRejectedValueOnce(new Error('boom'))
    const store = useWorldStore()
    store.worlds = [world('w1', '河岸小镇')]
    store.sessionWorld = { c1: 'w1' }

    expect(await store.deleteWorld('w1')).toBeNull()
    expect(store.worlds).toHaveLength(1)
    expect(store.sessionWorld.c1).toBe('w1')
  })
})
