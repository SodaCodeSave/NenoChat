import { describe, expect, it } from 'vitest'
import suggestionsSource from '@/components/chat/ReplySuggestions.vue?raw'
import inputSource from '@/components/chat/MessageInput.vue?raw'
import viewSource from '@/views/ConversationView.vue?raw'
import settingsSource from '@/components/settings/AiSettings.vue?raw'

describe('GalGame 快捷回复 UI', () => {
  it('候选区在点击时把文本交给上层发送', () => {
    expect(suggestionsSource).toContain("@click=\"emit('pick', text)\"")
    expect(suggestionsSource).toContain("(e: 'pick', text: string): void")
  })

  it('加载中显示占位胶囊，没有候选时不渲染', () => {
    expect(suggestionsSource).toContain("v-if=\"suggestions.length > 0 || loading\"")
    expect(suggestionsSource).toContain('animate-pulse')
  })

  it('输入框暴露 sendText，填充后走与手动发送相同的提交路径', () => {
    expect(inputSource).toMatch(/defineExpose\(\{\s*insertMention,\s*handleFiles,\s*failSend,\s*finishSend,\s*sendText\b/)
    expect(inputSource).toMatch(/function sendText\(content: string\): void \{[\s\S]*?text\.value = value[\s\S]*?submit\(\)/)
  })

  it('候选区挂在 MessageInput 之上，仅在 AI 单聊且模式开启时显示', () => {
    const suggestionsIndex = viewSource.indexOf('<ReplySuggestions')
    const inputIndex = viewSource.indexOf('<MessageInput')
    expect(suggestionsIndex).toBeGreaterThan(0)
    expect(suggestionsIndex).toBeLessThan(inputIndex)
    expect(viewSource).toContain('isAi.value && galgameEnabled.value')
    expect(viewSource).toContain('messageInput.value?.sendText(text)')
  })

  it('切换会话时清掉上一轮的候选', () => {
    expect(viewSource).toContain('if (prev && prev !== next) ai.clearSuggestions(prev)')
  })

  it('AI 设置页提供 GalGame 模式开关并即时保存', () => {
    expect(settingsSource).toContain('label="GalGame 模式"')
    expect(settingsSource).toContain('galgameEnabled = value')
    expect(settingsSource).toContain('saveGalgame()')
    expect(settingsSource).toContain('ai.saveSettings({ galgameEnabled: galgameEnabled.value })')
  })
})
