// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createApp, h, reactive, type App } from 'vue'
import { createPinia } from 'pinia'
import { SenderType, type Message } from '@nenochat/shared'
import { useUiStore } from '@/stores/ui'
import MessageItem from './MessageItem.vue'

let app: App | null = null
const host = document.createElement('div')
document.body.appendChild(host)

function mount(message: Partial<Message>, senderName = '', markdown = true): void {
  const pinia = createPinia()
  useUiStore(pinia).setAiMarkdown(markdown)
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

describe('NenoWorld NPC Markdown', () => {
  const content = '**Fresh bread** and *tea* <img src=x onerror=alert(1)>'
  const npcMessage: Partial<Message> = {
    senderType: SenderType.Actor,
    type: 'text',
    content,
    meta: { actor: { id: 'shopkeeper', name: 'Shopkeeper', role: 'Vendor' } },
  }

  it('formats NPC text with the safe chat renderer and keeps its identity', () => {
    mount(npcMessage, 'Shopkeeper')
    expect(host.querySelector('.ai-md strong')?.textContent).toBe('Fresh bread')
    expect(host.querySelector('.ai-md em')?.textContent).toBe('tea')
    expect(host.querySelector('.ai-md img')).toBeNull()
    expect(host.querySelector('.ai-md')?.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(host.textContent).toContain('Shopkeeper')
    expect(host.textContent).toContain('Vendor')
  })

  it('shows the original NPC text when AI Markdown is off', () => {
    mount(npcMessage, 'Shopkeeper', false)
    expect(host.querySelector('.ai-md')).toBeNull()
    expect(host.querySelector('.msg-text')?.textContent?.trim()).toBe(content)
  })

  it('does not extend Markdown rendering to user text', () => {
    mount({ senderType: SenderType.User, type: 'text', content: '**Hello**' }, 'User')
    expect(host.querySelector('.ai-md')).toBeNull()
    expect(host.textContent).toContain('**Hello**')
  })
})
