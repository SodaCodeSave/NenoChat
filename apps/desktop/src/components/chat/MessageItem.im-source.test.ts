// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { createPinia } from 'pinia'
import { SenderType, type ImMessageSource, type Message } from '@nenochat/shared'
import MessageItem from './MessageItem.vue'

let app: App | null = null
const host = document.createElement('div')
document.body.appendChild(host)

function imSource(adapter: ImMessageSource['adapter'], direction: ImMessageSource['direction']): ImMessageSource {
  return {
    adapter, connectionId: 'conn1', kind: 'private', targetId: 'owner',
    senderId: 'sender1', senderName: null, externalId: 'ext1',
    direction, status: direction === 'inbound' ? 'pending' : 'sent',
  }
}

function mountIm(source: ImMessageSource) {
  const message = {
    id: 'm1', conversationId: 'c1', senderId: 'ai', senderType: SenderType.Ai,
    type: 'text', content: '你好', seq: 1, createdAt: 0, updatedAt: 0,
    meta: { im: source },
  } as Message
  app = createApp({
    render: () => h(MessageItem, { message, senderName: 'AI', isOwn: false, showHeader: true }),
  })
  app.use(createPinia())
  app.mount(host)
}

function statusLabel(): string {
  return host.querySelector('p.text-muted')?.textContent ?? ''
}

afterEach(() => {
  app?.unmount()
  app = null
  host.innerHTML = ''
})

describe('IM 消息来源标签按适配器显示', () => {
  it('微信入站消息显示来自微信，不再显示 QQ', async () => {
    mountIm(imSource('weixin', 'inbound'))
    await nextTick()
    expect(statusLabel()).toContain('来自 微信')
    expect(statusLabel()).not.toContain('QQ')
  })

  it('微信出站消息显示微信已发送', async () => {
    mountIm(imSource('weixin', 'outbound'))
    await nextTick()
    expect(statusLabel()).toContain('微信 · 已发送')
    expect(statusLabel()).not.toContain('QQ')
  })

  it('QQ 入站消息仍显示来自 QQ', async () => {
    mountIm(imSource('qq', 'inbound'))
    await nextTick()
    expect(statusLabel()).toContain('来自 QQ')
  })

  it('onebot11 入站消息仍显示来自 QQ', async () => {
    mountIm(imSource('onebot11', 'inbound'))
    await nextTick()
    expect(statusLabel()).toContain('来自 QQ')
  })
})
