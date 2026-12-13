import { describe, expect, it } from 'vitest'
import headerSource from './ChatHeader.vue?raw'
import conversationSource from '@/views/ConversationView.vue?raw'
import settingsSource from '@/views/ConversationSettingsView.vue?raw'
import personaEditorSource from '@/components/settings/PersonaEditor.vue?raw'
import previewSource from '@/components/settings/PersonaPromptPreview.vue?raw'

describe('对话模式的界面入口', () => {
  it('桌面端头部把模式做成居中的胶囊分段选择器', () => {
    expect(headerSource).toContain('chatMode?: ChatMode')
    expect(headerSource).toContain("(e: 'change-mode', mode: ChatMode): void")
    expect(headerSource).toContain('grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]')
    expect(headerSource).toContain('role="group"')
    expect(headerSource).toContain('aria-label="切换到日常对话"')
    expect(headerSource).toContain('aria-label="切换到场景扮演"')
    expect(headerSource).toContain("@click=\"emit('change-mode', ChatMode.Daily)\"")
    expect(headerSource).toContain("@click=\"emit('change-mode', ChatMode.Roleplay)\"")
    // 旧入口已移除，副标题单独占一行
    expect(headerSource).not.toContain('v-else-if="subtitle"')
    expect(headerSource).toContain('v-if="subtitle"')
  })

  it('手机端把模式做成单个小胶囊，点一下切换', () => {
    expect(headerSource).toContain('v-if="!ui.isMobile"')
    expect(headerSource).toContain('v-else')
    expect(headerSource).toContain("isRoleplay ? '场景扮演' : '日常对话'")
    expect(headerSource).toContain(
      "@click=\"emit('change-mode', isRoleplay ? ChatMode.Daily : ChatMode.Roleplay)\"",
    )
  })

  it('会话页把模式接到 store 并直接切换', () => {
    expect(conversationSource).toContain(':chat-mode="chatMode"')
    expect(conversationSource).toContain('@change-mode="changeChatMode"')
    expect(conversationSource).toContain('async function changeChatMode(mode: ChatMode): Promise<void>')
    expect(conversationSource).toContain('ai.setChatMode(conversationId.value, mode)')
  })

  it('会话设置里也有同一个开关，说明两种模式的差别', () => {
    expect(settingsSource).toContain('对话模式')
    expect(settingsSource).toContain("isRoleplayMode ? '切回日常' : '进入扮演'")
    expect(settingsSource).toContain('不注入现实记忆与日程')
  })

  it('角色编辑页可以设新会话的默认模式', () => {
    expect(personaEditorSource).toContain('新会话默认模式')
    expect(personaEditorSource).toContain("form.defaultChatMode = value as 'daily' | 'roleplay'")
  })

  it('提示词预览可按模式对照', () => {
    expect(previewSource).toContain("label: '场景扮演'")
    expect(previewSource).toContain('chatMode: chatMode.value')
  })
})
