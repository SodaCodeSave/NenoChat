import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import app from '@/App.vue?raw'
import messageList from '@/components/chat/MessageList.vue?raw'
import messageInput from '@/components/chat/MessageInput.vue?raw'
import chatHeader from '@/components/chat/ChatHeader.vue?raw'
import conversationItem from '@/components/layout/ConversationItem.vue?raw'
import momentsView from '@/views/MomentsView.vue?raw'
import settingsView from '@/views/SettingsView.vue?raw'

const styles = readFileSync(new URL('./index.css', import.meta.url), 'utf8')

describe('聊天阅读列宽', () => {
  it('消息列与输入框共用同一个列宽上限', () => {
    expect(messageList).toContain('max-w-[var(--chat-col)]')
    expect(messageInput).toContain('max-w-[var(--chat-col)]')
    expect(styles).toContain('--chat-col: 820px')
  })
})

describe('启动落点', () => {
  it('有上次会话记录时落在会话页', () => {
    expect(app).toContain('async function landOnLastConversation')
    expect(app).toContain('lastConversationOf(servers.currentId')
    // 没有指定落点时回退到上次会话；启动统一走 landOnStartup
    expect(app).toContain('if (!path) return landOnLastConversation()')
    expect(app).toContain('await landOnStartup()')
  })

  it('手机端不跳转，否则会跳过会话列表', () => {
    const fn = app.slice(app.indexOf('async function landOnLastConversation'))
    expect(fn).toContain('if (useUiStore().isMobile) return false')
  })

  it('会话已删除时留在原地，不跳到空会话', () => {
    const fn = app.slice(app.indexOf('async function landOnLastConversation'))
    expect(fn).toContain('useConversationsStore().byId.get(id)')
  })
})

describe('响应式断点', () => {
  it('动态页两栏从 lg 起，平板区间保持单栏', () => {
    expect(momentsView).toContain('lg:grid-cols-[280px_minmax(0,1fr)]')
    expect(momentsView).not.toContain('md:grid-cols-[280px_minmax(0,1fr)]')
  })

  it('设置页目录到 xl 才出现，给正文留出宽度', () => {
    const dir = settingsView.slice(settingsView.indexOf('本页目录'))
    expect(dir).toContain('xl:block')
    expect(settingsView).not.toContain('w-[168px] shrink-0 py-6 pr-5 lg:block')
  })
})

describe('键盘可达性', () => {
  it('会话项是可用键盘激活的按钮', () => {
    expect(conversationItem).toContain('role="button"')
    expect(conversationItem).toContain('tabindex="0"')
    expect(conversationItem).toContain('@keydown.enter.self.prevent="onTap"')
    expect(conversationItem).toContain('@keydown.space.self.prevent="onTap"')
  })

  it('选中态用 aria-current 暴露给读屏', () => {
    expect(conversationItem).toContain(`:aria-current="props.active ? 'true' : undefined"`)
  })

  it('AI 会话不再常驻底色，靠 sparkles 角标区分', () => {
    expect(conversationItem).not.toContain('bg-surface-2/60')
  })

  it('全局焦点环只作用于键盘聚焦', () => {
    expect(styles).toContain('):focus-visible {')
    expect(styles).toContain('outline: 2px solid var(--accent);')
    expect(styles).toContain('outline-offset: 2px;')
  })
})

describe('聊天头部搜索入口', () => {
  it('按钮真的能打开搜索，不再是占位', () => {
    // 头部搜索键已改为「本会话搜索」，全局搜索在侧栏与 Ctrl+K
    expect(chatHeader).toContain('@click="emit(\'open-search\')"')
    expect(chatHeader).not.toContain('即将开放')
  })
})
