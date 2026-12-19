/* @vitest-environment happy-dom */
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'

const get = vi.hoisted(() => vi.fn())
vi.mock('@/api/http', () => ({ http: { get } }))
vi.mock('./QqScanSetup.vue', () => ({ default: { template: '<div />' } }))
vi.mock('./WeixinScanSetup.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/components/ui/form/SettingsCard.vue', () => ({ default: { template: '<section><slot /></section>' } }))
vi.mock('@/components/ui/form/Alert.vue', () => ({ default: { template: '<div><slot /></div>' } }))
vi.mock('@/components/ui/form/Button.vue', () => ({ default: { template: '<button><slot /></button>' } }))
vi.mock('@/components/ui/form/Field.vue', () => ({ default: { template: '<div><slot /></div>' } }))
vi.mock('@/components/ui/Icon.vue', () => ({ default: { template: '<span />' } }))
vi.mock('@/components/ui/form/Switch.vue', () => ({ default: { template: '<span />' } }))
vi.mock('@/components/ui/form/Select.vue', () => ({ default: { template: '<span />' } }))
vi.mock('@/components/ui/form/TextInput.vue', () => ({ default: { template: '<span />' } }))
vi.mock('@/components/ui/form/Textarea.vue', () => ({ default: { template: '<span />' } }))
vi.mock('@/components/ui/form/TypeToConfirmDialog.vue', () => ({ default: { template: '<span />' } }))
import ImBridgeSettings from './ImBridgeSettings.vue'

const flush = async () => { for (let i = 0; i < 12; i++) { await Promise.resolve(); await nextTick() } }

it('日志读取失败单独提示并可重试，保持已连接状态', async () => {
  const row = { id: 'test', label: '测试机器人', adapter: 'qq', enabled: true, status: 'connected', botId: 'test',
    endpoint: null, hasSecret: true, sandbox: true, qqMode: 'websocket', webhook: null, lastEventAt: null,
    boundId: null, personaId: null, conversationId: null, selectedConversationId: null, whiteList: [],
    groupMode: 'whitelist', allowVisitors: false }
  get.mockImplementation(async (url: string) => {
    if (url.endsWith('/events')) throw new Error('log unavailable')
    return { enabled: true, connections: [row], sessions: [], connectionLimit: 3 }
  })
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(ImBridgeSettings)
  try {
    app.mount(host)
    await flush()
    expect(host.textContent).toContain('已连接')
    expect(host.textContent).toContain('回复记录暂时无法读取')
    expect(host.textContent).not.toContain('状态刷新失败')
    get.mockImplementation(async (url: string) => url.endsWith('/events')
      ? { events: [{ id: 'event', kind: 'private', status: 'sent', reason: null, receivedAt: Date.now() }] }
      : { enabled: true, connections: [row], sessions: [], connectionLimit: 3 })
    ;[...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === '重试')!.click()
    await flush()
    expect(host.textContent).toContain('已确认发送')
    expect(host.textContent).not.toContain('回复记录暂时无法读取')
  } finally {
    app.unmount()
    host.remove()
  }
})
