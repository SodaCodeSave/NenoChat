// @vitest-environment happy-dom
import { createApp, nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({
  replace: vi.fn(),
  testProvider: vi.fn(),
  createProvider: vi.fn(),
  saveSettings: vi.fn(),
  openConversation: vi.fn(),
}))
vi.mock('vue-router', () => ({ useRouter: () => ({ replace: mock.replace }) }))
vi.mock('@/api/ai', () => ({ aiApi: {
  testProvider: mock.testProvider, createProvider: mock.createProvider, openConversation: mock.openConversation,
} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ isAuthenticated: true, user: { id: 'user' } }) }))
vi.mock('@/stores/servers', () => ({ useServersStore: () => ({ currentId: 'server' }) }))
vi.mock('@/stores/ai', () => ({ useAiStore: () => ({
  saveSettings: mock.saveSettings, userPersonas: [], load: async () => undefined,
}) }))
vi.mock('@/stores/conversations', () => ({ useConversationsStore: () => ({ refresh: async () => undefined }) }))
vi.mock('@/stores/ui', () => ({ useUiStore: () => ({ roleplayEnabled: false }) }))
vi.mock('@/components/layout/BrandLogo.vue', () => ({ default: { render: () => null } }))

import FirstRunView from './FirstRunView.vue'
import { firstRunKey } from '@/app/first-run-guide'

let app: ReturnType<typeof createApp>
let root: HTMLDivElement

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  mock.testProvider.mockResolvedValue({ ok: true, sample: 'ok' })
  mock.createProvider.mockResolvedValue({ provider: { id: 'provider' } })
  mock.saveSettings.mockResolvedValue(undefined)
  mock.openConversation.mockResolvedValue({ conversation: { id: 'chat' } })
  root = document.createElement('div')
  document.body.append(root)
  app = createApp(FirstRunView)
  app.mount(root)
})

afterEach(() => {
  app.unmount()
  root.remove()
})

function button(label: string): HTMLButtonElement {
  const result = [...root.querySelectorAll('button')].find((item) => item.textContent?.trim() === label)
  if (!result) throw new Error(`未找到按钮：${label}`)
  return result
}

async function submitWithKey() {
  button('OpenAI').click()
  await nextTick()
  const field = root.querySelector<HTMLInputElement>('input[type=password]')!
  field.value = 'not-a-real-key'
  field.dispatchEvent(new Event('input', { bubbles: true }))
  root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

describe('独立首次使用页', () => {
  it('测试通过才保存默认模型，用户主动点击后才创建普通对话', async () => {
    await submitWithKey()
    await vi.waitFor(() => expect(root.textContent).toContain('开始第一段对话'))
    expect(mock.testProvider).toHaveBeenCalledOnce()
    expect(mock.testProvider.mock.invocationCallOrder[0]).toBeLessThan(mock.createProvider.mock.invocationCallOrder[0]!)
    expect(mock.saveSettings).toHaveBeenCalledWith({
      defaultModelProviderId: 'provider', defaultModel: expect.any(String),
    })
    expect(localStorage.getItem('nenochat.drafts')).toBeNull()
    expect(mock.openConversation).not.toHaveBeenCalled()
    expect(mock.replace).not.toHaveBeenCalled()
    button('开始聊天').click()
    await vi.waitFor(() => expect(mock.replace).toHaveBeenCalledWith('/c/chat'))
    expect(mock.openConversation).toHaveBeenCalledWith({ fresh: true })
  })

  it('测试失败不写配置、不回显密钥，并留在当前步骤', async () => {
    mock.testProvider.mockRejectedValueOnce(new Error('错误值 not-a-real-key'))
    await submitWithKey()
    await vi.waitFor(() => expect(root.querySelector('[role=alert]')).toBeTruthy())
    expect(root.textContent).toContain('测试模型连接')
    expect(root.textContent).not.toContain('not-a-real-key')
    expect(mock.createProvider).not.toHaveBeenCalled()
    expect(mock.saveSettings).not.toHaveBeenCalled()
    expect(root.querySelector<HTMLInputElement>('input[type=password]')?.value).toBe('not-a-real-key')
  })

  it('保存默认模型失败后只重试保存，避免重复创建服务商', async () => {
    mock.saveSettings.mockRejectedValueOnce(new Error('保存失败'))
    await submitWithKey()
    await vi.waitFor(() => expect(root.querySelector('[role=alert]')).toBeTruthy())
    root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(root.textContent).toContain('开始第一段对话'))
    expect(mock.testProvider).toHaveBeenCalledOnce()
    expect(mock.createProvider).toHaveBeenCalledOnce()
    expect(mock.saveSettings).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(localStorage)).not.toContain('not-a-real-key')
  })

  it('在测试模型页点击换服务商会回到服务商选择页', async () => {
    button('OpenAI').click()
    await nextTick()
    expect(root.textContent).toContain('测试模型连接')
    button('换服务商').click()
    await nextTick()
    expect(root.textContent).toContain('选择 AI 服务商')
    expect(root.textContent).not.toContain('测试模型连接')
    expect(button('OpenAI')).toBeTruthy()
  })

  it('跳过只记录当前账号和服务器，不创建模型或会话', async () => {
    button('先跳过').click()
    await vi.waitFor(() => expect(mock.replace).toHaveBeenCalledWith('/'))
    expect(localStorage.getItem(firstRunKey('server', 'user'))).toBe('1')
    expect(mock.testProvider).not.toHaveBeenCalled()
    expect(mock.openConversation).not.toHaveBeenCalled()
  })
})
