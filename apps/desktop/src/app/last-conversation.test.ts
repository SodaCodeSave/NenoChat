import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  forgetLastConversation,
  lastConversationOf,
  rememberLastConversation,
} from './last-conversation'

const map = new Map<string, string>()

const storage = {
  getItem: (key: string) => map.get(key) ?? null,
  setItem: (key: string, value: string) => void map.set(key, value),
  removeItem: (key: string) => void map.delete(key),
  clear: () => map.clear(),
  key: (index: number) => [...map.keys()][index] ?? null,
  get length() {
    return map.size
  },
} as Storage

beforeEach(() => {
  map.clear()
  vi.stubGlobal('localStorage', storage)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('上次打开的会话', () => {
  it('写入后能读回同一个会话', () => {
    rememberLastConversation('srv-1', 'c-42')
    expect(lastConversationOf('srv-1')).toBe('c-42')
  })

  it('按服务器隔离，不会把另一个服务器的会话带过来', () => {
    rememberLastConversation('srv-1', 'c-42')
    rememberLastConversation('srv-2', 'c-99')
    expect(lastConversationOf('srv-1')).toBe('c-42')
    expect(lastConversationOf('srv-2')).toBe('c-99')
  })

  it('没有记录时返回 null', () => {
    expect(lastConversationOf('srv-1')).toBeNull()
    expect(lastConversationOf('')).toBeNull()
  })

  it('空参数不写入，避免写出无意义的键', () => {
    rememberLastConversation('', 'c-1')
    rememberLastConversation('srv-1', '')
    expect(map.size).toBe(0)
  })

  it('可以清除记录', () => {
    rememberLastConversation('srv-1', 'c-42')
    forgetLastConversation('srv-1')
    expect(lastConversationOf('srv-1')).toBeNull()
  })

  it('存储不可用或抛异常时降级为「没有记录」', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
      removeItem: () => {
        throw new Error('denied')
      },
    })
    expect(() => rememberLastConversation('srv-1', 'c-1')).not.toThrow()
    expect(lastConversationOf('srv-1')).toBeNull()
    expect(() => forgetLastConversation('srv-1')).not.toThrow()
  })
})
