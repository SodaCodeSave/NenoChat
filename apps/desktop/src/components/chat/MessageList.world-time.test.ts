// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { createPinia } from 'pinia'
import MessageList from './MessageList.vue'

let app: App | undefined
const host = document.createElement('div')
document.body.appendChild(host)
afterEach(() => { app?.unmount(); host.innerHTML = '' })

it('分页首条消息仍显示服务端保存的世界时间跳转分隔', async () => {
  const stamp = { worldId: 'world', timestamp: 0, tz: 'UTC', dayKey: '2033-01-05', hhmm: '01:00', jump: 1, boundary: 'jump' as const }
  app = createApp({ render: () => h(MessageList, { conversationId: 'c', messages: [{ id: 'm', conversationId: 'c', senderType: 'user', type: 'text', content: 'hello', seq: 2, createdAt: 1000, updatedAt: 1000, meta: { worldTime: stamp } }] }) })
  app.use(createPinia())
  app.mount(host)
  await nextTick()
  expect(host.textContent).toContain('世界时间调整 · 2033-01-05 01:00')
})
