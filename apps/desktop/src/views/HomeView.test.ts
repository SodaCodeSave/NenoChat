import { describe, expect, it } from 'vitest'
import source from './HomeView.vue?raw'

describe('主页无联系人引导', () => {
  it('联系人加载完成且为空时显示创建 AI 角色卡片', () => {
    expect(source).toContain("import { useContactsStore } from '@/stores/contacts'")
    expect(source).toContain('const noContacts = computed(() => !contacts.loading && contacts.friends.length === 0)')
    expect(source).toContain('v-else-if="noContacts"')
    expect(source).toContain('还没有联系人')
    expect(source).toContain('创建 AI 角色，立刻开始一段对话')
  })

  it('卡片的按钮直接跳转新建角色页', () => {
    expect(source).toContain('@click="router.push(\'/persona/new\')"')
  })
})

describe('关闭扮演后的主页', () => {
  it('角色卡片让位给通用助手入口，不管有没有好友都常显', () => {
    expect(source).toContain('v-if="!ui.roleplayEnabled"')
    expect(source).toContain('Neno 助手')
    expect(source).toContain('@click="openAssistant"')
    // 建角色卡片只在扮演开着时才有意义
    expect(source).toContain('v-else-if="noContacts"')
  })

  it('打开助手时不带 personaId，交给服务端收敛到唯一会话', () => {
    expect(source).toContain('const result = await aiApi.openConversation({})')
    expect(source).toContain('await conversations.refresh()')
  })
})
