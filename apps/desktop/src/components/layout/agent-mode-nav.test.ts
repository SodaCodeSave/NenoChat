import { describe, expect, it } from 'vitest'
import navRail from './NavRail.vue?raw'
import tabBar from './MobileTabBar.vue?raw'
import list from './ConversationList.vue?raw'
import home from '@/views/HomeView.vue?raw'
import router from '@/app/router?raw'

/**
 * 关闭角色扮演后整块界面退化为 Agent 客户端：
 * 左侧只剩「对话」，会话列表自带「新对话」，好友相关入口全部退场。
 */
describe('Agent 模式的导航', () => {
  it('侧边栏收成一项「对话」，通讯录与动态不再出现', () => {
    expect(navRail).toContain('const items = computed<NavItem[]>(() =>')
    expect(navRail).toContain("ui.roleplayEnabled ? BASE_ITEMS : [{ key: 'messages', icon: 'message', label: '对话', to: '/' }]")
    expect(navRail).toContain('v-for="item in visibleItems"')
  })

  it('手机底栏只留对话与我的', () => {
    expect(tabBar).toContain('const tabs = computed(() =>')
    expect(tabBar).toContain("ui.roleplayEnabled ? BASE_TABS : [{ ...BASE_TABS[0], label: '对话' }, BASE_TABS[3]]")
  })

  it('通讯录页面不能再靠手输地址绕回来', () => {
    expect(router).toContain("to.path.startsWith('/contacts')")
  })
})

describe('会话列表的新对话入口', () => {
  it('桌面与手机都有全宽「新对话」按钮，只在 Agent 模式出现', () => {
    expect(list.match(/v-if="!ui\.roleplayEnabled"/g)?.length).toBe(2)
    expect(list.match(/@click="createChat"/g)?.length).toBe(2)
    expect(list).toContain('新对话')
  })

  it('点一下直接建会话并进去，走 fresh 分支', () => {
    expect(list).toContain('const result = await aiApi.openConversation({ fresh: true })')
    expect(list).toContain('open(result.conversation.id)')
    expect(list).toContain('async function createChat(): Promise<void>')
  })

  it('列表标题与分组跟着模式改名', () => {
    expect(list).toContain("ui.roleplayEnabled ? '消息' : '对话'")
    expect(list).toContain("ui.roleplayEnabled ? 'AI 角色' : '最近对话'")
  })

  it('空列表提示指向新对话按钮', () => {
    expect(list).toContain('还没有会话，点上面的「新对话」开始')
  })
})

describe('Agent 模式的主页', () => {
  it('标题变成对话，新对话卡片常显', () => {
    expect(home).toContain("ui.roleplayEnabled ? '消息' : '对话'")
    expect(home).toContain('开始新对话')
  })
})
