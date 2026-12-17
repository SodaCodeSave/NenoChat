import { describe, expect, it } from 'vitest'
import source from './ConversationList.vue?raw'
import itemSource from './ConversationItem.vue?raw'
import mainLayout from '@/layouts/MainLayout.vue?raw'
import {
  RESIZE_COLLAPSE_THRESHOLD,
  RESIZE_EXPAND_THRESHOLD,
  RESIZE_HIDE_THRESHOLD,
  RESIZE_MAX_WIDTH,
  resolveDraggedWidth,
} from './conversation-list-width'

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

describe('主页会话侧栏流体收起', () => {
  it('宽度可在 160–360px 间自由调整，并支持 72px 头像栏与完全隐藏', () => {
    expect(source).toContain('transition-[width] duration-[350ms]')
    expect(source).toContain('width: `${ui.conversationListWidth}px`')
    expect(source).toContain('ui.setConversationListWidth(rawWidth, false)')
    expect(source).toContain('resolveDraggedWidth(latestRawWidth, resizeStartWidth)')
    expect(source).toContain('Change modes as soon as the pointer crosses a threshold')
    expect(source).toContain('ui.setConversationListWidth(finalWidth)')
    expect(source).toContain('requestAnimationFrame(() => ui.setConversationListWidth(finalWidth))')
    expect(source).toContain('w-full min-w-0 px-3 pt-3 pb-2')
    expect(source).toContain("isResizing ? 'transition-none'")
    expect(source).toContain('role="separator"')
  })

  it('主布局保持侧栏挂载并将剩余空间交给聊天主区', () => {
    expect(mainLayout).toContain('ui.isMobile ? isMobileHome.value : isChatArea.value')
    expect(mainLayout).not.toContain('!ui.conversationListCollapsed')
    expect(mainLayout).toContain('class="relative flex min-w-0 flex-1 flex-col overflow-hidden transition-[padding-bottom] duration-200 ease-out"')
  })

  it('头像固定在左侧，名称与摘要单行渐入；头像态保留未读提示', () => {
    expect(itemSource).toContain('duration-[350ms]')
    expect(itemSource).toContain('absolute top-1/2 right-2 left-[60px]')
    expect(itemSource).toContain("props.collapsed ? '-translate-x-2 opacity-0' : 'translate-x-0 opacity-100'")
    expect(itemSource).toContain('truncate text-[13.5px]')
    expect(itemSource).toContain('truncate text-[12px]')
    expect(itemSource).toContain('<Badge dot :tone="mentions > 0 ? \'mention\' : \'accent\'" />')
  })
})

describe('拖动阈值即时切换', () => {
  it('在扩大态拖过 160px 切成头像，低于 32px 隐藏', () => {
    expect(RESIZE_COLLAPSE_THRESHOLD).toBe(160)
    expect(RESIZE_HIDE_THRESHOLD).toBe(32)
    expect(resolveDraggedWidth(159, 240)).toBe(72)
    expect(resolveDraggedWidth(31, 240)).toBe(0)
  })

  it('头像态进一步向内会隐藏，向外过 176px 后恢复展开', () => {
    expect(resolveDraggedWidth(40, 72)).toBe(72)
    expect(resolveDraggedWidth(31, 72)).toBe(0)
    expect(resolveDraggedWidth(175, 72)).toBe(72)
    expect(resolveDraggedWidth(176, 72)).toBe(176)
  })

  it('隐藏态有回弹区，展开态最大限制为 360px', () => {
    expect(resolveDraggedWidth(48, 0)).toBe(0)
    expect(resolveDraggedWidth(49, 0)).toBe(72)
    expect(resolveDraggedWidth(1000, 240)).toBe(RESIZE_MAX_WIDTH)
  })
})
