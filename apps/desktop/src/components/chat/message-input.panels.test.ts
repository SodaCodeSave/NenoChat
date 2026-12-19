// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
import MessageInput from './MessageInput.vue'
import inputSource from './MessageInput.vue?raw'

const mocks = vi.hoisted(() => ({
  ui: {
    inputStyle: 'capsule',
    roleplayEnabled: true,
    isMobile: false,
    sendKey: 'ctrlEnter',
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

let app: App
let host: HTMLElement
const sceneNoteEnabled = ref(false)
const onSend = vi.fn()

beforeEach(async () => {
  host = document.createElement('div')
  document.body.appendChild(host)
  sceneNoteEnabled.value = false
  app = createApp({ render: () => h(MessageInput, { conversationId: 'c1', sceneNoteEnabled: sceneNoteEnabled.value, onSend }) })
  app.mount(host)
  await nextTick()
})

afterEach(() => {
  app.unmount()
  host.remove()
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

function byLabel(label: string): HTMLElement {
  return document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
}

function byText(text: string): HTMLElement {
  return Array.from(document.querySelectorAll<HTMLElement>('button')).find((el) =>
    el.textContent?.trim().includes(text),
  )!
}

function click(el: HTMLElement): void {
  el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
  el.click()
}

function emojiPanelOpen(): boolean {
  return !!Array.from(document.querySelectorAll('button')).find(
    (el) => el.textContent?.trim() === '😀',
  )
}

describe('表情面板与加号菜单', () => {
  it('点加号会收起已打开的表情面板，两个浮层不会同时出现', async () => {
    click(byLabel('更多输入选项'))
    await nextTick()
    click(byText('表情 / 贴纸'))
    await nextTick()
    expect(emojiPanelOpen()).toBe(true)

    click(byLabel('更多输入选项'))
    await nextTick()
    expect(emojiPanelOpen()).toBe(false)
    expect(byText('附件')).toBeTruthy()
  })

  it('场外说明经加号添加、可移除，只作为下一次普通发送的独立参数', async () => {
    click(byLabel('更多输入选项'))
    await nextTick()
    expect(byText('场外说明')).toBeUndefined()
    sceneNoteEnabled.value = true
    await nextTick()
    await addSceneNote('不要快进')
    click(byLabel('移除场外说明'))
    await nextTick()
    expect(byText('不要快进')).toBeUndefined()
    await addSceneNote('慢一点表演')
    const main = host.querySelector('textarea')!
    main.value = '我把茶端上桌。'
    main.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    click(byLabel('发送'))
    expect(onSend).toHaveBeenCalledWith('我把茶端上桌。', undefined, undefined, undefined, '慢一点表演')
  })

  async function addSceneNote(note: string): Promise<void> {
    // 没有场外入口的前置断言可能留着已打开的菜单。
    if (!byText('场外说明')) {
      click(byLabel('更多输入选项'))
      await nextTick()
    }
    click(byText('场外说明'))
    await nextTick()
    const box = host.querySelector('textarea[maxlength="1000"]') as HTMLTextAreaElement
    box.value = note
    box.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    click(byText('添加'))
    await nextTick()
  }

  it('点输入框会同时收起表情面板', async () => {
    click(byLabel('更多输入选项'))
    await nextTick()
    click(byText('表情 / 贴纸'))
    await nextTick()
    expect(emojiPanelOpen()).toBe(true)

    click(document.querySelector('textarea')!)
    await nextTick()
    expect(emojiPanelOpen()).toBe(false)
  })

  it('点输入区外自动收起表情面板，点输入区内不误关', async () => {
    click(byLabel('更多输入选项'))
    await nextTick()
    click(byText('表情 / 贴纸'))
    await nextTick()
    expect(emojiPanelOpen()).toBe(true)

    const inside = document.querySelector('.field-shell')!
    inside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    await nextTick()
    expect(emojiPanelOpen()).toBe(true)

    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    await nextTick()
    expect(emojiPanelOpen()).toBe(false)
  })

  it('点输入区外同时收起加号菜单', async () => {
    click(byLabel('更多输入选项'))
    await nextTick()
    expect(byText('附件')).toBeTruthy()

    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    await nextTick()
    expect(byText('附件')).toBeUndefined()
  })
})

describe('浮层监听的生命周期', () => {
  it('挂载时注册点外部监听，卸载时摘掉', () => {
    expect(inputSource).toContain("document.addEventListener('pointerdown', onDocumentPointerDown)")
    expect(inputSource).toContain(
      "document.removeEventListener('pointerdown', onDocumentPointerDown)",
    )
  })

  it('监听只判断输入区根节点，不拦输入区内点击', () => {
    expect(inputSource).toContain('if (rootEl.value?.contains(event.target as Node)) return')
    expect(inputSource).toContain('ref="rootEl"')
  })
})


describe('停止 AI 生成', () => {
  it.each(['capsule', 'classic'])('%s 输入未填内容也能点停止，不会发送新消息', async (style) => {
    const stop = vi.fn()
    const send = vi.fn()
    const stopping = ref(false)
    app.unmount()
    mocks.ui.inputStyle = style
    try {
      app = createApp({
        render: () => h(MessageInput, {
          conversationId: 'c1', aiMode: true, canStopGeneration: true,
          stoppingGeneration: stopping.value, onStopGeneration: stop, onSend: send,
        }),
      })
      app.mount(host)
      await nextTick()
      const button = (style === 'capsule' ? byLabel('停止生成') : byText('停止生成')) as HTMLButtonElement
      expect(button).toBeTruthy()
      expect(button.disabled).toBe(false)
      button.click()
      expect(stop).toHaveBeenCalledTimes(1)
      expect(send).not.toHaveBeenCalled()
      stopping.value = true
      await nextTick()
      expect(button.disabled).toBe(true)
    } finally {
      mocks.ui.inputStyle = 'capsule'
    }
  })
})
