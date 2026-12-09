import { describe, expect, it } from 'vitest'
import itemSource from './MessageItem.vue?raw'
import listSource from './MessageList.vue?raw'

describe('AI 消息不显示分条总数', () => {
  it('消息气泡不渲染分条尾巴', () => {
    expect(itemSource).not.toContain('共 {{ aiGroupSize }} 条')
    expect(itemSource).not.toContain('aiGroupSize')
    expect(itemSource).not.toContain('showAiTail')
  })

  it('消息列表不再统计和传递分条总数', () => {
    expect(listSource).not.toContain('aiGroupSize')
    expect(listSource).not.toContain('ai-group-size')
    expect(listSource).not.toContain('供最后一条显示')
  })
})
