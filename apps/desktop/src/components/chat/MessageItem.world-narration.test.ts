// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createApp, h, reactive, type App } from 'vue'
import { createPinia } from 'pinia'
import { SenderType, type Message } from '@nenochat/shared'
import MessageItem from './MessageItem.vue'

let app: App | null = null
const host = document.createElement('div')
document.body.appendChild(host)

function mount(message: Partial<Message>, senderName = ''): void {
  const pinia = createPinia()
  app = createApp({
    render: () =>
      h(MessageItem, {
        message: reactive({
          id: 'm1',
          conversationId: 'c1',
          senderId: null,
          senderType: SenderType.System,
          type: 'system',
          content: '',
          seq: 1,
          createdAt: 0,
          updatedAt: 0,
          ...message,
        }) as Message,
        senderName,
        isOwn: false,
        showHeader: true,
      }),
  })
  app.use(pinia)
  app.mount(host)
}

afterEach(() => {
  app?.unmount()
  app = null
  host.innerHTML = ''
})

describe('世界旁白', () => {
  it('居中、弱化，不做成某个人的发言', () => {
    mount({ content: '*你到了二十四小时便利店*' })
    const line = host.querySelector('p')
    expect(line?.textContent?.trim()).toBe('*你到了二十四小时便利店*')
    expect(line?.className).toContain('text-center')
    expect(line?.className).toContain('italic')
    // 旁白没有发言人，也不该落成「未知用户」的气泡
    expect(host.textContent).not.toContain('未知用户')
  })

  it('世界人物的消息仍然带自己的名字和身份', () => {
    mount(
      {
        senderType: SenderType.Actor,
        type: 'text',
        content: '水在那儿，五块一瓶。',
        meta: { actor: { id: 'a1', name: '周叔', role: '店员' } },
      },
      '周叔',
    )
    expect(host.textContent).toContain('周叔')
    expect(host.textContent).toContain('店员')
    expect(host.textContent).toContain('水在那儿')
  })
})
