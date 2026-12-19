// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createApp, h, reactive, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { SenderType, type Message } from '@nenochat/shared'
import MessageItem from './MessageItem.vue'
import { useUiStore, type MessageDisplayFlags } from '@/stores/ui'

let app: App | null = null
const host = document.createElement('div')
document.body.appendChild(host)

function mount(isOwn: boolean, flags: Partial<MessageDisplayFlags> = {}, worldTime = false): void {
  const pinia = createPinia()
  setActivePinia(pinia)
  const ui = useUiStore()
  ui.setMessageStyle('qq')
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
          type: 'text',
          content: '你好',
          meta: worldTime ? { worldTime: { worldId: 'w', timestamp: 0, tz: 'UTC', dayKey: '1970-01-01', hhmm: '12:34', jump: 0 } } : null,
          seq: 1,
          createdAt: 0,
          updatedAt: 0,
        }) as Message,
        senderName: 'Zed',
        isOwn,
        showHeader: true,
      }),
  })
  app.use(pinia)
  app.mount(host)
}

const content = (): HTMLElement | null =>
  host.querySelector('[data-message-content]') as HTMLElement | null
const hasHeader = (): boolean => Boolean(host.querySelector('span.font-medium'))
const hasAvatar = (): boolean => Boolean(host.querySelector('[style*="width: 36px"]'))

function reset(): void {
  app?.unmount()
  app = null
  host.innerHTML = ''
}

afterEach(() => {
  reset()
  localStorage.clear()
})

describe('QQ 气泡样式显示细分', () => {
  it('默认双方气泡、头像与头部全部显示', () => {
    mount(true)
    expect(content()?.className).toContain('msg-bubble')
    expect(content()?.className).toContain('bg-accent')
    expect(hasHeader()).toBe(true)
    expect(hasAvatar()).toBe(true)
  })

  it('关闭我方气泡只影响自己的消息', () => {
    mount(true, { ownBubble: false })
    expect(content()?.className).not.toContain('msg-bubble')
    expect(content()?.className).not.toContain('bg-accent')
    expect(hasAvatar()).toBe(true)

    reset()
    mount(false, { ownBubble: false })
    expect(content()?.className).toContain('msg-bubble')
    expect(content()?.className).toContain('bg-surface-2')
  })

  it('关闭对方气泡只影响对方的消息', () => {
    mount(false, { otherBubble: false })
    expect(content()?.className).not.toContain('msg-bubble')
    expect(content()?.className).not.toContain('bg-surface-2')

    reset()
    mount(true, { otherBubble: false })
    expect(content()?.className).toContain('msg-bubble')
    expect(content()?.className).toContain('bg-accent')
  })

  it('头像开关按发送方生效', () => {
    mount(true, { ownAvatar: false })
    expect(hasAvatar()).toBe(false)

    reset()
    mount(false, { ownAvatar: false })
    expect(hasAvatar()).toBe(true)

    reset()
    mount(false, { otherAvatar: false })
    expect(hasAvatar()).toBe(false)
  })

  it('ID 头部开关按发送方生效，关闭后整个头部隐藏', () => {
    mount(true, { ownId: false })
    expect(hasHeader()).toBe(false)

    reset()
    mount(false, { ownId: false })
    expect(hasHeader()).toBe(true)

    reset()
    mount(false, { otherId: false })
    expect(hasHeader()).toBe(false)
  })
})

it('世界时间仅在现有消息头时间可见时一起展示', () => {
  mount(false, {}, true)
  expect(host.textContent).toContain('世界 12:34')
  reset()
  mount(false, { otherId: false }, true)
  expect(host.textContent).not.toContain('世界 12:34')
})
