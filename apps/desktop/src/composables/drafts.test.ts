import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearDraft, readDraft, writeDraft } from './drafts'

/** node 环境没有 localStorage，装一个最简实现 */
const storage = new Map<string, string>()

beforeEach(() => {
  storage.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
    clear: () => storage.clear(),
  })
})

describe('会话草稿', () => {
  it('按会话隔离读写', () => {
    writeDraft('c1', '写到一半的话')
    writeDraft('c2', '另一个会话')
    expect(readDraft('c1')).toBe('写到一半的话')
    expect(readDraft('c2')).toBe('另一个会话')
    expect(readDraft('c3')).toBe('')
  })

  it('空白内容等于删除', () => {
    writeDraft('c1', '草稿')
    writeDraft('c1', '   ')
    expect(readDraft('c1')).toBe('')
  })

  it('clearDraft 只删指定会话', () => {
    writeDraft('c1', 'a')
    writeDraft('c2', 'b')
    clearDraft('c1')
    expect(readDraft('c1')).toBe('')
    expect(readDraft('c2')).toBe('b')
  })

  it('坏数据按空处理', () => {
    storage.set('nenochat.drafts', '{不是 JSON')
    expect(readDraft('c1')).toBe('')
    writeDraft('c1', 'x')
    expect(readDraft('c1')).toBe('x')
  })

  it('超出条目上限时淘汰最久未写的会话', () => {
    for (let index = 0; index < 45; index += 1) writeDraft(`c${index}`, `稿 ${index}`)
    expect(readDraft('c0')).toBe('')
    expect(readDraft('c44')).toBe('稿 44')
  })

  it('超长内容截断到 8000 字', () => {
    writeDraft('c1', 'x'.repeat(9000))
    expect(readDraft('c1').length).toBe(8000)
  })
})
