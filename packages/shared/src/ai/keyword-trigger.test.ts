import { describe, expect, it } from 'vitest'
import { describeTriggerKeywords, matchesTriggerKeywords } from './keyword-trigger'

describe('matchesTriggerKeywords', () => {
  it('关键词留空时每次都触发', () => {
    expect(matchesTriggerKeywords('随便聊两句', [])).toBe(true)
    expect(matchesTriggerKeywords('', [])).toBe(true)
  })

  it('关键词非空时命中任意一个即可，不区分大小写', () => {
    expect(matchesTriggerKeywords('帮我画一张猫', ['画图', '画一张'])).toBe(true)
    expect(matchesTriggerKeywords('SEARCH the web', ['search'])).toBe(true)
    expect(matchesTriggerKeywords('今天天气不错', ['画图'])).toBe(false)
  })

  it('always 打开时无视关键词', () => {
    expect(matchesTriggerKeywords('普通聊天', ['画图'], true)).toBe(true)
  })

  it('空字符串关键词会被忽略', () => {
    expect(matchesTriggerKeywords('普通聊天', ['  '])).toBe(true)
  })
})

describe('describeTriggerKeywords', () => {
  it('文案与触发语义一致', () => {
    expect(describeTriggerKeywords([])).toBe('未设置关键词，每次对话都会触发')
    expect(describeTriggerKeywords(['画图'])).toBe('命中任一关键词时触发：画图')
    expect(describeTriggerKeywords(['画图'], true)).toBe('每次对话都会触发')
  })
})
