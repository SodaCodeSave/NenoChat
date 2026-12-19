// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createApp, h, reactive, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { SenderType, type Message } from '@nenochat/shared'
import MessageItem from './MessageItem.vue'
import { useUiStore, type MessageDisplayFlags, type MessageStyle } from '@/stores/ui'

let app: App | null = null
const host = document.createElement('div')
document.body.appendChild(host)

function mount(
  message: Partial<Message>,
  style: MessageStyle,
  isOwn: boolean,
  flags: Partial<MessageDisplayFlags> = {},
): void {
  const pinia = createPinia()
  setActivePinia(pinia)
  const ui = useUiStore()
  ui.setMessageStyle(style)
  for (const [key, value] of Object.entries(flags)) {
    ui.setMessageDisplay(key as keyof MessageDisplayFlags, value)
  }
  app = createApp({
    render: () =>
      h(MessageItem, {
        message: reactive({
          id: 'm1',
          conversationId: 'c1',
          senderId: isOwn ? 'me' : 'other',
          senderType: SenderType.User,
          type: 'image',
          content: '',
          seq: 1,
          createdAt: 0,
          updatedAt: 0,
          ...message,
        }) as Message,
        senderName: '我',
        isOwn,
        showHeader: true,
      }),
  })
  app.use(pinia)
  app.mount(host)
}

/** 图片分支里的说明文字段落 */
function caption(): HTMLParagraphElement | null {
  return Array.from(host.querySelectorAll('p')).find((p) => p.textContent?.includes('看看这张')) ?? null
}

afterEach(() => {
  app?.unmount()
  app = null
  host.innerHTML = ''
  localStorage.clear()
})

describe('图片附言的气泡', () => {
  it('QQ 样式下自己发的图片附言包进气泡', () => {
    mount({ content: '看看这张' }, 'qq', true)
    expect(caption()?.className).toContain('bg-accent')
    expect(caption()?.className).toContain('rounded-2xl')
  })

  it('QQ 样式下别人发的图片附言包进浅色气泡', () => {
    mount({ content: '看看这张' }, 'qq', false)
    expect(caption()?.className).toContain('bg-surface-2')
    expect(caption()?.className).not.toContain('bg-accent')
  })

  it('QQ 样式下关闭我方气泡后自己的附言保持平铺', () => {
    mount({ content: '看看这张' }, 'qq', true, { ownBubble: false })
    expect(caption()?.className).not.toContain('bg-accent')
    expect(caption()?.className).not.toContain('rounded-2xl')
  })

  it('QQ 样式下关闭对方气泡后别人的附言保持平铺', () => {
    mount({ content: '看看这张' }, 'qq', false, { otherBubble: false })
    expect(caption()?.className).not.toContain('bg-surface-2')
    expect(caption()?.className).not.toContain('rounded-2xl')
  })

  it('discord 样式不加气泡', () => {
    mount({ content: '看看这张' }, 'discord', true)
    expect(caption()?.className).not.toContain('bg-accent')
    expect(caption()?.className).not.toContain('bg-surface-2')
  })

  it('纯图片没有附言时不渲染说明段落', () => {
    mount({ content: '' }, 'qq', true)
    expect(caption()).toBeNull()
  })
})
