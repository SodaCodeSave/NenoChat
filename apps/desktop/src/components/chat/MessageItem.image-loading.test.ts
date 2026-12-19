// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { createPinia } from 'pinia'
import { SenderType, type Message } from '@nenochat/shared'

const resolve = vi.hoisted(() => vi.fn(async (url: string) => url))
vi.mock('@/platform/file-cache', () => ({ resolveAttachmentUrl: resolve }))
vi.mock('@/api/http', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/api/http')>()
  return { ...original, resolveFileUrl: (url: string | null) => url }
})
import MessageItem from './MessageItem.vue'

let app: App | undefined
const host = document.createElement('div')
document.body.appendChild(host)
const preview = vi.fn()

function mount(thumbUrl?: string): void {
  const message = {
    id: 'm1', conversationId: 'c1', senderId: 'u1', senderType: SenderType.User,
    type: 'image', content: '', seq: 1, createdAt: 0, updatedAt: 0,
    meta: { attachments: [{ id: 'a1', kind: 'image', url: '/original', thumbUrl, filename: 'photo' }] },
  } as unknown as Message
  app = createApp({ render: () => h(MessageItem, { message, senderName: 'A', isOwn: false, showHeader: true, onPreview: preview }) })
  app.use(createPinia())
  app.mount(host)
}
afterEach(() => { app?.unmount(); host.innerHTML = ''; resolve.mockClear(); preview.mockClear() })

describe('图片消息', () => {
  it('列表只加载缩略图，点击预览原图', async () => {
    mount('/thumb')
    await nextTick()
    expect(resolve).toHaveBeenCalledWith('/thumb', 'image')
    expect(resolve).not.toHaveBeenCalledWith('/original', 'image')
    expect(host.querySelector('img[src="/thumb"]')).not.toBeNull()
    host.querySelector('button:has(img[src="/thumb"])')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(preview).toHaveBeenCalledWith('/original', expect.anything())
  })
  it('没有独立缩略图时不加载原图，仍可点击打开', async () => {
    mount('/original')
    await nextTick()
    expect(resolve).not.toHaveBeenCalled()
    expect(host.querySelector('img[src="/original"]')).toBeNull()
    const button = [...host.querySelectorAll('button')].find(el => el.textContent?.includes('点击查看图片'))!
    button.click()
    expect(preview).toHaveBeenCalledWith('/original', expect.anything())
  })
})
