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
  it('角色卡片让位给新对话入口，不管有没有好友都常显', () => {
    expect(source).toContain('v-if="!ui.roleplayEnabled"')
    expect(source).toContain('开始新对话')
    expect(source).toContain('@click="openNewChat"')
    // 建角色卡片只在扮演开着时才有意义
    expect(source).toContain('v-else-if="noContacts"')
  })

  it('开新对话时带 fresh，不再收敛到同一条会话', () => {
    expect(source).toContain('const result = await aiApi.openConversation({ fresh: true })')
    expect(source).toContain('await conversations.refresh()')
  })

  it('Agent 模式下没有通讯录入口，快捷卡片只留一张', () => {
    expect(source).toContain('v-if="ui.roleplayEnabled"')
    expect(source).toContain("ui.roleplayEnabled ? 'grid-cols-2' : 'grid-cols-1'")
  })
})
