// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
import MessageInput from './MessageInput.vue'

const mock = vi.hoisted(() => ({
  ui: { inputStyle: 'capsule', roleplayEnabled: true, isMobile: false, sendKey: 'ctrlEnter' },
  upload: vi.fn(),
}))
vi.mock('@/api/files', () => ({ uploadFile: mock.upload }))
vi.mock('@/stores/ui', () => ({ useUiStore: () => mock.ui }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: null }) }))
vi.mock('@/stores/stickers', () => ({
  useStickersStore: () => ({ packs: [], loading: false, load: vi.fn() }),
}))
vi.mock('@/stores/members', () => ({
  useMembersStore: () => ({ of: () => [], displayName: () => '' }),
}))
vi.mock('@/stores/voice', () => ({
  useVoiceStore: () => ({ asrReady: false, load: vi.fn() }),
}))
vi.mock('@/composables/use-voice-recorder', () => ({
  useVoiceRecorder: () => ({
    state: { value: 'idle' }, seconds: { value: 0 }, error: { value: null },
    start: vi.fn(), stop: vi.fn(), cancel: vi.fn(),
  }),
}))

const image = (name: string) => new File(['fake-image'], name, { type: 'image/png' })
const uploaded = (name: string) => ({
  id: name, mime: 'image/png', filename: name, size: 10, url: '/' + name,
})
const send = vi.fn()
const attachment = vi.fn()
const conversationId = ref('chat-a')
const aiMode = ref(true)
const composer = ref<{ handleFiles: (files: File[]) => Promise<void> }>()
let app: App
let host: HTMLDivElement

beforeEach(async () => {
  mock.upload.mockReset()
  conversationId.value = 'chat-a'
  aiMode.value = true
  send.mockClear()
  attachment.mockClear()
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  app = createApp({
    render: () => h(MessageInput, {
      ref: composer, conversationId: conversationId.value, aiMode: aiMode.value,
      onSend: send, onAttachment: attachment,
    }),
  })
  app.mount(host)
  await nextTick()
})

afterEach(() => {
  app.unmount()
  host.remove()
  localStorage.clear()
})

function button(label: string): HTMLButtonElement | null {
  return host.querySelector('[aria-label="' + label + '"]')
}

describe('聊天输入框的图片上传失败', () => {
  it('只重试失败原图，保留已上传图片和输入文字，直到用户明确发送', async () => {
    const bad = image('retry.png')
    const good = image('good.png')
    mock.upload.mockRejectedValueOnce(new Error('网络错误'))
      .mockResolvedValueOnce(uploaded(good.name))
      .mockResolvedValueOnce(uploaded(bad.name))
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!
    textarea.value = '保留这段正文'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await composer.value!.handleFiles([bad, good])
    expect(button('重试上传 retry.png')).not.toBeNull()
    expect(host.querySelector('img[alt="good.png"]')).not.toBeNull()
    button('重试上传 retry.png')!.click()
    await vi.waitFor(() => expect(host.querySelector('img[alt="retry.png"]')).not.toBeNull())
    expect(mock.upload.mock.calls.map(([file]) => file)).toEqual([bad, good, bad])
    expect(button('重试上传 retry.png')).toBeNull()
    expect(textarea.value).toBe('保留这段正文')
    expect(send).not.toHaveBeenCalled()
    button('发送')!.click()
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]?.[0]).toBe('保留这段正文')
    expect(send.mock.calls[0]?.[2]).toEqual([expect.objectContaining({ id: 'good.png' }), expect.objectContaining({ id: 'retry.png' })])
  })

  it('移除失败条目不发送，也不写入草稿或其他持久状态', async () => {
    mock.upload.mockRejectedValue(new Error('网络错误'))
    await composer.value!.handleFiles([image('remove.png')])
    button('移除 remove.png')!.click()
    await nextTick()
    expect(button('重试上传 remove.png')).toBeNull()
    expect(localStorage.length).toBe(0)
    expect(send).not.toHaveBeenCalled()
    expect(attachment).not.toHaveBeenCalled()
  })

  it('切换会话会取消旧上传并丢弃忽略取消的迟到结果', async () => {
    let resolve!: (value: ReturnType<typeof uploaded>) => void
    mock.upload.mockReturnValueOnce(new Promise((done) => { resolve = done }))
    const first = composer.value!.handleFiles([image('old.png'), image('queued.png')])
    const signal = mock.upload.mock.calls[0]?.[1].signal as AbortSignal
    conversationId.value = 'chat-b'
    await nextTick()
    expect(signal.aborted).toBe(true)
    resolve(uploaded('old.png'))
    await first
    expect(mock.upload).toHaveBeenCalledTimes(1)
    expect(host.querySelector('img[alt="old.png"]')).toBeNull()
    expect(button('重试上传 old.png')).toBeNull()
    expect(attachment).not.toHaveBeenCalled()
  })

  it('AI 模式拒绝非图片和空图片，普通聊天保留原本上传后发送附件的方式', async () => {
    await composer.value!.handleFiles([new File(['body'], 'report.txt', { type: 'text/plain' }), new File([], 'empty.png', { type: 'image/png' })])
    expect(mock.upload).not.toHaveBeenCalled()
    aiMode.value = false
    await nextTick()
    const file = image('regular.png')
    mock.upload.mockRejectedValueOnce(new Error('网络错误')).mockResolvedValueOnce(uploaded(file.name))
    await composer.value!.handleFiles([file])
    button('重试上传 regular.png')!.click()
    await vi.waitFor(() => expect(attachment).toHaveBeenCalledTimes(1))
    expect(mock.upload.mock.calls[1]?.[0]).toBe(file)
    expect(send).not.toHaveBeenCalled()
  })
  it('普通文件上传失败后可重试或移除，重试成功只发送一次', async () => {
    aiMode.value = false
    await nextTick()
    const file = new File(['body'], 'report.txt', { type: 'text/plain' })
    mock.upload.mockRejectedValueOnce(new Error('网络错误')).mockResolvedValueOnce({ ...uploaded(file.name), mime: 'text/plain' })
    await composer.value!.handleFiles([file])
    expect(button('重试上传 report.txt')).not.toBeNull()
    expect(button('移除 report.txt')).not.toBeNull()
    expect(attachment).not.toHaveBeenCalled()
    button('重试上传 report.txt')!.click()
    await vi.waitFor(() => expect(attachment).toHaveBeenCalledTimes(1))
    expect(attachment.mock.calls[0]?.[0]).toMatchObject({ type: 'file' })
    mock.upload.mockRejectedValueOnce(new Error('网络错误'))
    await composer.value!.handleFiles([file])
    button('移除 report.txt')!.click()
    await nextTick()
    expect(button('重试上传 report.txt')).toBeNull()
    expect(attachment).toHaveBeenCalledTimes(1)
  })

  it('切回会话保留已上传图片与中断任务，重试后才恢复上传', async () => {
    let resolve!: (value: ReturnType<typeof uploaded>) => void
    mock.upload.mockResolvedValueOnce(uploaded('ready.png'))
      .mockImplementationOnce(() => new Promise((done) => { resolve = done }))
      .mockResolvedValueOnce(uploaded('pending.png'))
    await composer.value!.handleFiles([image('ready.png')])
    const pending = composer.value!.handleFiles([image('pending.png')])
    conversationId.value = 'chat-b'; await nextTick()
    resolve(uploaded('pending.png')); await pending
    expect(host.querySelector('img[alt="ready.png"]')).toBeNull()
    conversationId.value = 'chat-a'; await nextTick()
    expect(host.querySelector('img[alt="ready.png"]')).not.toBeNull()
    expect(button('重试上传 pending.png')).not.toBeNull()
    expect(host.textContent).toContain('上传已中断')
    expect(mock.upload).toHaveBeenCalledTimes(2)
    button('重试上传 pending.png')!.click()
    await vi.waitFor(() => expect(host.querySelector('img[alt="pending.png"]')).not.toBeNull())
  })

})
