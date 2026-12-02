import { describe, expect, it } from 'vitest'
import {
  extractNenoActions,
  isLikelyApiKey,
  maskApiKey,
  nenoActionInstruction,
  NENO_ACTION_LIMIT,
  stripNenoActions,
} from './agent-actions'

describe('extractNenoActions', () => {
  it('取出指令并剥掉指令块', () => {
    const text = '已经把主题换成深色。\n[[action:{"type":"set_theme","theme":"dark"}]]'
    const result = extractNenoActions(text)
    expect(result.actions).toEqual([{ type: 'set_theme', theme: 'dark' }])
    expect(result.text).toBe('已经把主题换成深色。')
  })

  it('多条指令按出现顺序保留', () => {
    const text = [
      '好，两处都改了。',
      '[[action:{"type":"set_theme","theme":"dark"}]]',
      '[[action:{"type":"set_accent","accent":"violet"}]]',
    ].join('\n')
    const result = extractNenoActions(text)
    expect(result.actions).toHaveLength(2)
    expect(result.actions[1]).toEqual({ type: 'set_accent', accent: 'violet' })
  })

  it('坏 JSON 与不认识的类型直接丢弃，正文仍被清理', () => {
    const text = '试试。\n[[action:{"type":"rm_rf"}]]\n[[action:{oops}]]'
    const result = extractNenoActions(text)
    expect(result.actions).toHaveLength(0)
    expect(result.text).toBe('试试。')
  })

  it('没在白名单里的跳转目标不成立', () => {
    const text = '[[action:{"type":"navigate","to":"/admin"}]]'
    expect(extractNenoActions(text).actions).toHaveLength(0)

    const ok = extractNenoActions('[[action:{"type":"navigate","to":"/settings/ai"}]]')
    expect(ok.actions).toEqual([{ type: 'navigate', to: '/settings/ai' }])
  })

  it('set_notify 只给 type 时不产生动作', () => {
    expect(extractNenoActions('[[action:{"type":"set_notify"}]]').actions).toHaveLength(0)
  })

  it('超过上限的部分丢掉', () => {
    const line = '[[action:{"type":"set_theme","theme":"dark"}]]\n'
    const result = extractNenoActions('改了。\n' + line.repeat(NENO_ACTION_LIMIT + 2))
    expect(result.actions).toHaveLength(NENO_ACTION_LIMIT)
  })

  it('普通含花括号的正文不会被误伤', () => {
    const text = '配置写成 {"type":"set_theme"} 就行。'
    expect(stripNenoActions(text)).toBe(text)
  })
})

describe('isLikelyApiKey', () => {
  it('识别常见密钥前缀', () => {
    expect(isLikelyApiKey('sk-proj-abcdefghijklmnopqrstuvwxyz')).toBe(true)
    expect(isLikelyApiKey('AIzaSyA1234567890abcdefghijklmnop')).toBe(true)
  })

  it('普通句子与带空格的内容不算密钥', () => {
    expect(isLikelyApiKey('帮我把主题换成深色')).toBe(false)
    expect(isLikelyApiKey('sk-short')).toBe(false)
    expect(isLikelyApiKey('sk-abc def ghi jkl mno pqr stu')).toBe(false)
  })
})

describe('maskApiKey', () => {
  it('只留头尾', () => {
    expect(maskApiKey('sk-1234567890abcdef')).toBe('sk-123••••cdef')
  })

  it('太短的整段隐藏', () => {
    expect(maskApiKey('short')).toBe('••••')
  })
})

describe('nenoActionInstruction', () => {
  it('交代了权限边界与指令格式', () => {
    const text = nenoActionInstruction()
    expect(text).toContain('[[action:')
    expect(text).toContain('不要修改服务商密钥')
  })
})
