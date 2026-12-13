import { describe, expect, it } from 'vitest'
import source from './StorageSettings.vue?raw'

describe('存储与数据里的删除操作', () => {
  it('提供删除聊天记录和删除 AI 记忆两个入口', () => {
    expect(source).toContain('deleteAllMessages()')
    expect(source).toContain('deleteAllMemories()')
    expect(source).toContain('删除聊天记录')
    expect(source).toContain('删除 AI 记忆')
  })

  it('删除聊天记录必须确认且可勾选同时删除本机记录', () => {
    expect(source).toContain('title="删除全部聊天记录？"')
    expect(source).toContain('type="checkbox"')
    expect(source).toContain('同时删除本机聊天记录')
    expect(source).toContain('AI 也会忘记这段历史')
    expect(source).toContain('@confirm="deleteServerHistory"')
  })

  it('删除 AI 记忆也必须确认', () => {
    expect(source).toContain('title="删除全部 AI 记忆？"')
    expect(source).toContain('@confirm="deleteAiMemories"')
  })
})
