import { describe, expect, it } from 'vitest'
import { stripPlaceholderNotes } from './message-notes'

describe('stripPlaceholderNotes', () => {
  it('剥掉与历史注记同形的表情和图片文案', () => {
    expect(stripPlaceholderNotes('你好（发了一个表情包）')).toBe('你好')
    expect(stripPlaceholderNotes('（发了表情包：开心）在吗')).toBe('在吗')
    expect(stripPlaceholderNotes('早上好（发送了一张图片）')).toBe('早上好')
    expect(stripPlaceholderNotes('看这个（发了 3 张图片）')).toBe('看这个')
    expect(stripPlaceholderNotes('（这条消息带了图片：一只猫）好看')).toBe('好看')
    expect(stripPlaceholderNotes('（随消息发来了图片：一只猫）好看')).toBe('好看')
  })

  it('保留正常的括号内容', () => {
    expect(stripPlaceholderNotes('我（真的）不知道')).toBe('我（真的）不知道')
  })
})
