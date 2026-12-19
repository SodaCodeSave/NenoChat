import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed } from 'vue'

let drafts: typeof import('./drafts')
const storage = new Map<string, string>()
const key = (id: string) => drafts.makeDraftKey(['server-1', 'user-1'], id)

beforeEach(async () => {
  storage.clear()
  vi.resetModules()
  vi.stubGlobal('localStorage', {
    getItem: (name: string) => storage.get(name) ?? null,
    setItem: (name: string, value: string) => void storage.set(name, value),
  })
  drafts = await import('./drafts')
})

describe('会话草稿', () => {
  it('按账号、服务器和会话隔离草稿', () => {
    drafts.writeDraft(key('c1'), '写到一半的话')
    drafts.writeDraft(key('c2'), '另一个会话')
    expect(drafts.readDraft(key('c1'))).toBe('写到一半的话')
    expect(drafts.readDraft(key('c2'))).toBe('另一个会话')
    expect(drafts.readDraft(drafts.makeDraftKey(['server-2', 'user-1'], 'c1'))).toBe('')
    expect(drafts.readDraft(drafts.makeDraftKey(['server-1', 'user-2'], 'c1'))).toBe('')
    expect(drafts.makeDraftKey(null, 'c1')).toBe('')
  })

  it('会话列表角标对写入、删除和空白即时响应', () => {
    const badge = computed(() => drafts.hasDraft(key('c1')))
    expect(badge.value).toBe(false)
    drafts.writeDraft(key('c1'), '草稿')
    expect(badge.value).toBe(true)
    drafts.writeDraft(key('c1'), '   ')
    expect(badge.value).toBe(false)
    drafts.writeDraft(key('c1'), '草稿')
    drafts.clearDraft(key('c1'))
    expect(badge.value).toBe(false)
  })

  it('仅恢复有归属的新草稿，不暴露或覆盖旧版无归属数据', async () => {
    const legacy = JSON.stringify({ c1: '旧版隐私草稿' })
    storage.set('nenochat.drafts', legacy)
    expect(drafts.readDraft(key('c1'))).toBe('')
    drafts.writeDraft(key('c1'), '已确认归属的草稿')
    vi.resetModules()
    drafts = await import('./drafts')
    expect(drafts.readDraft(key('c1'))).toBe('已确认归属的草稿')
    expect(storage.get('nenochat.drafts')).toBe(legacy)
  })

  it('坏数据按空处理', () => {
    storage.set('nenochat.drafts.v2', '{不是 JSON')
    expect(drafts.readDraft(key('c1'))).toBe('')
    drafts.writeDraft(key('c1'), 'x')
    expect(drafts.readDraft(key('c1'))).toBe('x')
  })

  it('超出条目上限时淘汰最久未写的会话', () => {
    for (let index = 0; index < 45; index += 1) drafts.writeDraft(key(String(index)), `稿 ${index}`)
    expect(drafts.readDraft(key('0'))).toBe('')
    expect(drafts.readDraft(key('44'))).toBe('稿 44')
  })

  it('超长内容截断到 8000 字', () => {
    drafts.writeDraft(key('c1'), 'x'.repeat(9000))
    expect(drafts.readDraft(key('c1')).length).toBe(8000)
  })
})
