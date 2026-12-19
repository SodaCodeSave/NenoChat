// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, type App } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import ConversationSettingsView from './ConversationSettingsView.vue'

const mocks = vi.hoisted(() => ({
  detail: vi.fn(),
  sharedChatModel: vi.fn(),
  providerOf: vi.fn(),
  personaOf: vi.fn(),
  ui: { isMobile: false, roleplayEnabled: true, nenoWorldEnabled: false },
}))

vi.mock('@/api/endpoints', () => ({ conversationApi: { detail: mocks.detail }, userApi: {} }))
vi.mock('@/api/ai', () => ({ aiApi: { sharedChatModel: mocks.sharedChatModel } }))
vi.mock('@/stores/ai', () => ({
  useAiStore: () => ({
    personaOf: mocks.personaOf,
    providerOf: mocks.providerOf,
    load: async () => {},
    chatModeOf: () => 'daily',
  }),
}))
vi.mock('@/stores/conversations', () => ({ useConversationsStore: () => ({ byId: new Map() }) }))
vi.mock('@/stores/members', () => ({ useMembersStore: () => ({ load: async () => {} }) }))
vi.mock('@/stores/messages', () => ({ useMessagesStore: () => ({}) }))
vi.mock('@/stores/servers', () => ({ useServersStore: () => ({ currentId: 'test' }) }))
vi.mock('@/stores/ui', () => ({ useUiStore: () => mocks.ui }))
vi.mock('@/stores/world', () => ({
  useWorldStore: () => ({
    sessionWorld: {},
    loadWorlds: async () => {},
    loadSessionWorld: async () => {},
  }),
}))
vi.mock('@/components/ai/MemoryPanel.vue', () => ({ default: { render: () => null } }))
vi.mock('@/components/ai/SchedulePanel.vue', () => ({ default: { render: () => null } }))

const target = { render: () => null }

let app: App | null = null
let host: HTMLElement

afterEach(() => {
  app?.unmount()
  host?.remove()
  vi.clearAllMocks()
})

async function openSettings(options: {
  type?: 'ai' | 'group'
  mobile?: boolean
  override?: string
  shared?: boolean
} = {}) {
  const { type = 'ai', mobile = false, override = null, shared = false } = options
  mocks.ui.isMobile = mobile
  mocks.personaOf.mockReturnValue({ id: 'r1', name: '测试角色', modelOverride: override, providerId: null })
  mocks.providerOf.mockReturnValue({ id: 'p1', model: 'default-chat' })
  mocks.sharedChatModel.mockResolvedValue({ enabled: shared, defaultProviderModel: 'shared-chat' })
  mocks.detail.mockResolvedValue({
    conversation: { type, name: '测试会话' },
    me: { role: 'member', userId: 'self' },
    members: [],
  })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/settings/conversation/:conversationId', name: 'conversation-settings', component: ConversationSettingsView },
      { path: '/settings/:section?', name: 'settings', component: target },
      { path: '/persona/:personaId', name: 'persona-editor', component: target },
    ],
  })
  host = document.createElement('div')
  document.body.append(host)
  await router.push({ name: 'conversation-settings', params: { conversationId: 'c1' } })
  app = createApp({ render: () => h(RouterView) }).use(router)
  app.mount(host)
  await vi.waitFor(() => expect(host.textContent).not.toContain('加载中…'))
  return router
}

const modelLink = () => Array.from(host.querySelectorAll('a'))
  .find((anchor) => anchor.textContent?.includes('当前模型'))

describe('打开会话设置并点击当前模型', () => {
  it('桌面继承默认时第一项打开全局服务商设置', async () => {
    const router = await openSettings()
    const link = await vi.waitFor(() => {
      const row = modelLink()
      expect(row?.textContent).toContain('default-chat')
      expect(row?.textContent).toContain('跟随全局')
      return row!
    })
    expect(link.parentElement?.firstElementChild).toBe(link)
    link.click()
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/settings/ai#providers'))
  })

  it('移动端角色覆盖时打开角色的模型与回复，并保留回到会话设置的路径', async () => {
    const router = await openSettings({ mobile: true, override: 'role-chat' })
    const link = await vi.waitFor(() => {
      const row = modelLink()
      expect(row?.textContent).toContain('role-chat')
      expect(row?.textContent).toContain('角色专用')
      return row!
    })
    link.click()
    await vi.waitFor(() => expect(router.currentRoute.value.hash).toBe('#persona-model'))
    expect(router.currentRoute.value.name).toBe('persona-editor')
    expect(router.currentRoute.value.params.personaId).toBe('r1')
    expect(router.currentRoute.value.query.from).toBe('/settings/conversation/c1')
  })

  it('共享模式显示服务器指定的模型，不暴露客户端自己的模型', async () => {
    await openSettings({ shared: true })
    await vi.waitFor(() => expect(modelLink()?.textContent).toContain('shared-chat'))
    expect(modelLink()?.textContent).toContain('服务器统一配置')
    expect(modelLink()?.textContent).not.toContain('default-chat')
  })

  it('群设置不出现模型行，也不请求 AI 共享模型', async () => {
    await openSettings({ type: 'group' })
    expect(modelLink()).toBeUndefined()
    expect(mocks.sharedChatModel).not.toHaveBeenCalled()
  })
})
