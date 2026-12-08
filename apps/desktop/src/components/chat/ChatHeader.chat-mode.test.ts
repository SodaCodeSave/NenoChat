import { describe, expect, it } from 'vitest'
import headerSource from './ChatHeader.vue?raw'
import conversationSource from '@/views/ConversationView.vue?raw'
import settingsSource from '@/views/ConversationSettingsView.vue?raw'
import personaEditorSource from '@/components/settings/PersonaEditor.vue?raw'
import previewSource from '@/components/settings/PersonaPromptPreview.vue?raw'

describe('对话模式的界面入口', () => {
  it('头部把模式做成标题下那行状态兼切换入口', () => {
    expect(headerSource).toContain('chatMode?: ChatMode')
    expect(headerSource).toContain("(e: 'toggle-mode'): void")
    expect(headerSource).toContain("isRoleplay ? '场景扮演' : '日常对话'")
    // 有模式按钮时不再渲染副标题，两者占同一行
    expect(headerSource).toContain('v-else-if="subtitle"')
  })

  it('会话页把模式接到 store 并直接切换', () => {
    expect(conversationSource).toContain(':chat-mode="chatMode"')
    expect(conversationSource).toContain('@toggle-mode="toggleChatMode"')
    expect(conversationSource).toContain('ai.setChatMode(conversationId.value, next)')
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
