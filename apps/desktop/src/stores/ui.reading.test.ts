import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const storage = new Map<string, string>()
const vars = new Map<string, string>()
const root = {
  classList: { toggle: vi.fn() },
  dataset: {} as Record<string, string>,
  style: {
    setProperty: (name: string, value: string) => void vars.set(name, value),
    removeProperty: (name: string) => void vars.delete(name),
  },
}

function installStubs(): void {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
    clear: () => storage.clear(),
  })
  vi.stubGlobal('document', { documentElement: root })
  vi.stubGlobal('window', {
    matchMedia: vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  })
}

async function freshUi() {
  vi.resetModules()
  const mod = await import('./ui')
  setActivePinia(createPinia())
  return mod
}

/**
 * resetModules 会重建整条依赖链，时间格式开关与 ui store 必须是同一次加载的实例，
 * 否则测试读到的是两份互不相干的模块状态。
 */
async function freshWithClock() {
  vi.resetModules()
  const uiMod = await import('./ui')
  const conversation = await import('@/composables/conversation')
  setActivePinia(createPinia())
  return { useUiStore: uiMod.useUiStore, formatMessageTime: conversation.formatMessageTime }
}

const serverSettings = {
  theme: 'system',
  accent: 'blue',
  fontScale: 1,
  density: 'cozy',
  sendKey: 'enter',
  locale: 'zh-CN',
  reduceMotion: false,
  chatBgUrl: null,
  chatBgAccent: null,
}

beforeEach(() => {
  storage.clear()
  vars.clear()
  root.dataset = {}
})

describe('阅读与时间偏好', () => {
  it('字号写进 --chat-font-scale，并记住档位', async () => {
    installStubs()
    const { useUiStore } = await freshUi()
    const ui = useUiStore()

    expect(ui.fontScale).toBe(1)
    ui.setFontScale(1.25)

    expect(vars.get('--chat-font-scale')).toBe('1.25')
    expect(storage.get('nenochat.fontScale')).toBe('1.25')
  })

  it('密度写进 data-density，紧张档可跨会话读回', async () => {
    installStubs()
    const { useUiStore } = await freshUi()
    useUiStore().setDensity('compact')

    expect(root.dataset.density).toBe('compact')

    const { useUiStore: again } = await freshUi()
    expect(again().density).toBe('compact')
  })

  it('列宽档位换算成像素写进 --chat-col', async () => {
    installStubs()
    const { useUiStore } = await freshUi()
    const ui = useUiStore()

    expect(vars.get('--chat-col')).toBe('820px')
    ui.setChatColWidth('wide')
    expect(vars.get('--chat-col')).toBe('1040px')
    ui.setChatColWidth('narrow')
    expect(vars.get('--chat-col')).toBe('640px')
  })

  it('服务端下发的任意倍率吸附到最近的档位', async () => {
    installStubs()
    const { useUiStore } = await freshUi()
    const ui = useUiStore()

    ui.applyServerSettings({ ...serverSettings, fontScale: 1.1, density: 'compact' } as never)

    expect(ui.fontScale).toBe(1.12)
    expect(ui.density).toBe('compact')
    expect(vars.get('--chat-font-scale')).toBe('1.12')
  })

  it('时间格式切换后消息时间改用中文 12 小时制', async () => {
    installStubs()
    const { useUiStore, formatMessageTime } = await freshWithClock()
    const ui = useUiStore()
    // 用「今天」的时间点，才会走同一天的分支（否则前缀变成月/日）
    const todayAt = (hour: number, minute: number): number => {
      const date = new Date()
      date.setHours(hour, minute, 0, 0)
      return date.getTime()
    }
    const at = todayAt(14, 5)

    expect(formatMessageTime(at)).toMatch(/14:05$/)
    ui.setTimeFormat('12h')
    expect(formatMessageTime(at)).toMatch(/^今天 下午 2:05$/)

    // 午夜与正午是 12 小时制最容易写错的两个点
    ui.setTimeFormat('24h')
    expect(formatMessageTime(todayAt(0, 9))).toMatch(/00:09$/)
    ui.setTimeFormat('12h')
    expect(formatMessageTime(todayAt(0, 9))).toMatch(/^今天 上午 12:09$/)
    expect(formatMessageTime(todayAt(12, 0))).toMatch(/^今天 下午 12:00$/)
  })

  it('成员栏开合与列表筛选跟着本机记忆', async () => {
    installStubs()
    const { useUiStore } = await freshUi()
    const ui = useUiStore()

    expect(ui.membersPanelOpen).toBe(true)
    ui.toggleMembersPanel()
    ui.setConversationFilter('unread')
    ui.toggleListSection('groups')

    const { useUiStore: again } = await freshUi()
    const next = again()
    expect(next.membersPanelOpen).toBe(false)
    expect(next.conversationFilter).toBe('unread')
    expect(next.isListSectionCollapsed('groups')).toBe(true)
    // 再点一次恢复展开，本地列表同步清掉
    next.toggleListSection('groups')
    expect(next.isListSectionCollapsed('groups')).toBe(false)
  })
})
