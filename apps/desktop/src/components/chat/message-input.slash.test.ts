// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import MessageInput from './MessageInput.vue'
import type { ModelCandidate } from './slash-commands'

const mocks = vi.hoisted(() => ({
  ui: {
    inputStyle: 'capsule',
    roleplayEnabled: true,
    isMobile: false,
    sendKey: 'enter',
  },
  stickerLoad: vi.fn(),
  voiceLoad: vi.fn(),
}))

vi.mock('@/stores/ui', () => ({ useUiStore: () => mocks.ui }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: null }) }))
vi.mock('@/stores/stickers', () => ({
  useStickersStore: () => ({ packs: [], loading: false, load: mocks.stickerLoad }),
}))
vi.mock('@/stores/members', () => ({
  useMembersStore: () => ({ of: () => [], displayName: () => '' }),
}))
vi.mock('@/stores/voice', () => ({
  useVoiceStore: () => ({ asrReady: false, load: mocks.voiceLoad }),
}))
vi.mock('@/composables/use-voice-recorder', () => ({
  useVoiceRecorder: () => ({
    state: { value: 'idle' },
    seconds: { value: 0 },
    error: { value: null },
    start: vi.fn(),
    stop: vi.fn(),
    cancel: vi.fn(),
  }),
}))

const candidates: ModelCandidate[] = [
  { providerId: 'openai', providerName: 'OpenAI', model: 'gpt-4o', value: 'OpenAI/gpt-4o' },
  { providerId: 'azure', providerName: 'Azure', model: 'gpt-4o', value: 'Azure/gpt-4o' },
  { providerId: 'azure', providerName: 'Azure', model: 'claude-3', value: 'Azure/claude-3' },
]

let app: App | null = null
let host: HTMLElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
})

afterEach(() => {
  app?.unmount()
  app = null
  host.remove()
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

async function settle(): Promise<void> {
  await nextTick()
  await nextTick()
}

function mountInput(props: Record<string, unknown> = {}) {
  const onSend = vi.fn()
  const onCommand = vi.fn()
  app = createApp({
    render: () =>
      h(MessageInput, {
        conversationId: 'c1',
        aiMode: true,
        modelCandidates: candidates,
        onSend,
        onCommand,
        ...props,
      }),
  })
  app.component('Button', {
    inheritAttrs: false,
    render: () => h('button'),
  })
  app.mount(host)
  return { onSend, onCommand }
}

function textarea(): HTMLTextAreaElement {
  return document.querySelector('textarea')!
}

async function type(value: string): Promise<void> {
  const el = textarea()
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
  await settle()
}

async function press(key: string, init: KeyboardEventInit = {}): Promise<void> {
  textarea().dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
  )
  await settle()
}

function popupButtons(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('.field-shell .pop-in button'))
}

describe('输入 / 打开指令补齐', () => {
  it('输入 / 弹出指令列表，回车补齐 /model 后继续补模型名，再回车执行且不进消息', async () => {
    const { onSend, onCommand } = mountInput()
    await type('/')
    expect(popupButtons().length).toBe(2)
    expect(document.body.textContent).toContain('/model [供应商/模型名]')
    expect(document.body.textContent).toContain('/help')

    await press('Enter')
    expect(textarea().value).toBe('/model ')
    expect(document.body.textContent).toContain('OpenAI/gpt-4o')
    expect(document.body.textContent).toContain('Azure/gpt-4o')

    await press('Enter')
    expect(textarea().value).toBe('/model OpenAI/gpt-4o')
    expect(popupButtons().length).toBe(0)

    await press('Enter')
    expect(onCommand).toHaveBeenCalledWith({
      name: 'model',
      args: 'OpenAI/gpt-4o',
      raw: '/model OpenAI/gpt-4o',
    })
    expect(onSend).not.toHaveBeenCalled()
    expect(textarea().value).toBe('')
  })

  it('Tab 同样可以补齐，/he 补成 /help 后回车执行', async () => {
    const { onSend, onCommand } = mountInput()
    await type('/he')
    expect(popupButtons().length).toBe(1)
    expect(document.body.textContent).toContain('/help')

    await press('Tab')
    expect(textarea().value).toBe('/help')
    expect(popupButtons().length).toBe(0)

    await press('Enter')
    expect(onCommand).toHaveBeenCalledWith({ name: 'help', args: '', raw: '/help' })
    expect(onSend).not.toHaveBeenCalled()
    expect(textarea().value).toBe('')
  })

  it('完整敲出 /model 后按 Tab 补空格并展开模型候选', async () => {
    mountInput()
    await type('/model')
    expect(popupButtons().length).toBe(0)

    await press('Tab')
    expect(textarea().value).toBe('/model ')
    expect(popupButtons().length).toBe(3)
  })

  it('同名模型都用 供应商/模型名 列出，输入前缀过滤到指定服务商', async () => {
    const { onCommand } = mountInput()
    await type('/model gpt-4o')
    expect(popupButtons().map((el) => el.textContent)).toEqual([
      expect.stringContaining('OpenAI/gpt-4o'),
      expect.stringContaining('Azure/gpt-4o'),
    ])

    await type('/model Azure/')
    expect(popupButtons().map((el) => el.textContent)).toEqual([
      expect.stringContaining('Azure/gpt-4o'),
      expect.stringContaining('Azure/claude-3'),
    ])

    await type('/model Azure/gpt')
    expect(popupButtons().map((el) => el.textContent)).toEqual([
      expect.stringContaining('Azure/gpt-4o'),
    ])
    await press('Enter')
    expect(textarea().value).toBe('/model Azure/gpt-4o')
    await press('Enter')
    expect(onCommand).toHaveBeenCalledWith({
      name: 'model',
      args: 'Azure/gpt-4o',
      raw: '/model Azure/gpt-4o',
    })
  })

  it('完整输入 /model 回车直接执行（查看当前模型），不用先补空格', async () => {
    const { onCommand, onSend } = mountInput()
    await type('/model')
    await press('Enter')
    expect(onCommand).toHaveBeenCalledWith({ name: 'model', args: '', raw: '/model' })
    expect(onSend).not.toHaveBeenCalled()
    expect(textarea().value).toBe('')
  })

  it('未知指令也按指令处理并清空输入框，由上层提示', async () => {
    const { onCommand, onSend } = mountInput()
    await type('/nope foo')
    await press('Enter')
    expect(onCommand).toHaveBeenCalledWith({ name: 'unknown', args: '', raw: '/nope foo' })
    expect(onSend).not.toHaveBeenCalled()
    expect(textarea().value).toBe('')
  })

  it('Esc 收起补齐框但保留输入', async () => {
    mountInput()
    await type('/')
    expect(popupButtons().length).toBe(2)
    await press('Escape')
    expect(popupButtons().length).toBe(0)
    expect(textarea().value).toBe('/')
  })

  it('非 AI 会话不启用指令，/model 照常作为消息发送', async () => {
    const { onCommand, onSend } = mountInput({ aiMode: false, modelCandidates: [] })
    await type('/model Azure/gpt-4o')
    expect(popupButtons().length).toBe(0)
    await press('Enter')
    expect(onCommand).not.toHaveBeenCalled()
    expect(onSend).toHaveBeenCalledWith(
      '/model Azure/gpt-4o',
      undefined,
      undefined,
      undefined,
    )
  })
})
