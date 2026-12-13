import { describe, expect, it } from 'vitest'
import source from './ConversationSettingsView.vue?raw'

describe('AI 会话设置页的单会话清理', () => {
  it('提供这个会话专属的删除聊天记录与删除 AI 记忆入口', () => {
    expect(source).toContain('deleteConversationMessages(conversationId.value)')
    expect(source).toContain('deleteConversationMemories(conversationId.value)')
    expect(source).toContain('删除聊天记录')
    expect(source).toContain('删除 AI 记忆')
  })

  it('两个入口都要确认，删除聊天记录可勾选同时删本机记录', () => {
    expect(source).toContain('title="删除这个会话的聊天记录？"')
    expect(source).toContain('title="删除这个会话的 AI 记忆？"')
    expect(source).toContain('type="checkbox"')
    expect(source).toContain('同时删除本机聊天记录')
    expect(source).toContain('AI 也会忘记这段历史')
    expect(source).toContain('@confirm="clearConversationHistory"')
    expect(source).toContain('@confirm="clearConversationMemory"')
  })

  it('删除记录只影响这个会话，会话本身保留', () => {
    expect(source).toContain('会话本身会保留')
    expect(source).toContain('其它会话与角色记忆不受影响')
  })
})
