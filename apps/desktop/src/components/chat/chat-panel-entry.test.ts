import { describe, expect, it } from 'vitest'
import headerSource from './ChatHeader.vue?raw'
import conversationSource from '@/views/ConversationView.vue?raw'
import settingsSource from '@/views/ConversationSettingsView.vue?raw'
import memoryPanelSource from '@/components/ai/MemoryPanel.vue?raw'
import schedulePanelSource from '@/components/ai/SchedulePanel.vue?raw'

describe('AI 会话设置里的记忆与日程', () => {
  it('聊天头部只保留搜索、成员与设置入口', () => {
    expect(headerSource).not.toContain('icon="memory"')
    expect(headerSource).not.toContain('icon="calendar"')
    expect(headerSource).not.toContain("'open-memory'")
    expect(headerSource).not.toContain("'toggle-schedule'")
    expect(headerSource).not.toContain('scheduleActive')
  })

  it('聊天页不挂载记忆与日程面板', () => {
    expect(conversationSource).not.toContain('MemoryPanel')
    expect(conversationSource).not.toContain('SchedulePanel')
    expect(conversationSource).not.toContain('mobileMemoryOpen')
    expect(conversationSource).not.toContain('showSchedule')
  })

  it('AI 会话设置页内嵌两个面板', () => {
    expect(settingsSource).toContain("import MemoryPanel from '@/components/ai/MemoryPanel.vue'")
    expect(settingsSource).toContain("import SchedulePanel from '@/components/ai/SchedulePanel.vue'")
    expect(settingsSource).toContain(':message-id="turnMemoryMessageId"')
    expect(settingsSource).toContain('@show-all="showAllMemories"')
    expect(settingsSource).toContain('<SchedulePanel :conversation-id="conversationId" embedded />')
  })

  it('桌面用折叠区块、手机用底部抽屉，并共享互斥状态', () => {
    expect(settingsSource).toContain('const activePanel = ref<PanelKey | null>(null)')
    expect(settingsSource).toContain('activePanel.value = activePanel.value === key ? null : key')
    expect(settingsSource).toContain('name="chevronDown"')
    expect(settingsSource).toContain('animate-sheet-up')
    expect(settingsSource).toContain('@click.self="activePanel = null"')
    expect(settingsSource).toContain('<Teleport to="body">')
  })

  it('面板内嵌时不重复标题与关闭按钮', () => {
    expect(memoryPanelSource).toContain('embedded?: boolean')
    expect(memoryPanelSource).toContain('v-if="!props.embedded" icon="close"')
    expect(memoryPanelSource).toContain('<h2 v-if="!props.embedded"')
    expect(schedulePanelSource).toContain('embedded?: boolean')
    expect(schedulePanelSource).toContain('v-if="!props.embedded" icon="close"')
    expect(schedulePanelSource).toContain('<h2 v-if="!props.embedded"')
  })
})
