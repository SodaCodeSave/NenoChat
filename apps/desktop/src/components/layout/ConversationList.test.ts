import { describe, expect, it } from 'vitest'
import source from './ConversationList.vue?raw'

describe('会话列表顶部加号', () => {
  it('手机端和桌面端都改为创建 AI 角色', () => {
    expect(source).toContain('function createPersona(): void {')
    expect(source).toContain("router.push('/persona/new')")
    expect(source).toContain('label="创建 AI 角色"')
    expect(source.match(/label="创建 AI 角色"/g)).toHaveLength(2)
  })

  it('不再挂新建会话弹窗，空列表提示指向创建角色', () => {
    expect(source).not.toContain('NewChatDialog')
    expect(source).not.toContain('dialogOpen')
    expect(source).toContain('还没有会话，创建 AI 角色开始聊天吧')
  })
})

describe('会话筛选与分组折叠', () => {
  it('仅未读筛选先过未读再过关键词', () => {
    expect(source).toContain("const unreadOnly = ui.conversationFilter === 'unread'")
    expect(source).toContain('if (unreadOnly && !(c.unreadCount ?? 0)) return false')
  })

  it('分组标题渲染成可折叠按钮，折叠状态跟着偏好走', () => {
    expect(source).toContain('ui.toggleListSection(section.key)')
    expect(source).toContain('ui.isListSectionCollapsed(section.key)')
    expect(source).toContain(':aria-expanded="!ui.isListSectionCollapsed(section.key)"')
  })

  it('空态区分「没有未读」与「真的一条都没有」', () => {
    expect(source).toContain("if (ui.conversationFilter === 'unread') return '没有未读会话'")
  })
})
