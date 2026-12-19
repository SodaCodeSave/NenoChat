// @vitest-environment happy-dom
import { createApp, h, nextTick } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import SearchDialog from './SearchDialog.vue'

const { query, push, ui } = vi.hoisted(() => ({ query: vi.fn(), push: vi.fn(), ui: { commandOpen: true } }))
vi.mock('@/api/search', () => ({ searchApi: { query } }))
vi.mock('@/api/endpoints', () => ({ conversationApi: { create: vi.fn() } }))
vi.mock('@/stores/ui', () => ({ useUiStore: () => ui }))
vi.mock('@/stores/conversations', () => ({ useConversationsStore: () => ({ refresh: vi.fn() }) }))
vi.mock('@/composables/conversation', () => ({ useConversationTitle: () => (conversation: { name: string }) => conversation.name }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))

let app: ReturnType<typeof createApp>
let host: HTMLElement
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await nextTick() }
const response = (name: string) => ({ messages: [], users: [], conversations: [{ id: name, name, type: 'direct' }] })
beforeEach(() => { vi.useFakeTimers(); query.mockReset(); push.mockReset(); ui.commandOpen = true; host = document.createElement('div'); document.body.appendChild(host) })
afterEach(() => { app?.unmount(); host.remove(); vi.useRealTimers() })
it('输入变化立即移除旧结果，迟到的失败和完成不能影响新请求，输入法回车不导航', async () => {
  let rejectOld!: (e: Error) => void
  let resolveNew!: (v: unknown) => void
  query.mockResolvedValueOnce(response('旧结果')).mockImplementationOnce(() => new Promise((_, reject) => { rejectOld = reject })).mockImplementationOnce(() => new Promise((resolve) => { resolveNew = resolve }))
  app = createApp({ render: () => h(SearchDialog) }); app.mount(host)
  const input = document.body.querySelector('input')!
  const enter = (value: string) => { input.value = value; input.dispatchEvent(new Event('input')) }
  enter('一'); await vi.advanceTimersByTimeAsync(230); await flush()
  expect(document.body.textContent).toContain('旧结果')
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true }))
  expect(push).not.toHaveBeenCalled()
  enter('二'); await nextTick(); expect(document.body.textContent).not.toContain('旧结果')
  await vi.advanceTimersByTimeAsync(230)
  enter('三'); await vi.advanceTimersByTimeAsync(230)
  rejectOld(new Error('旧错误')); await flush()
  expect(document.body.textContent).toContain('搜索中')
  expect(document.body.textContent).not.toContain('旧错误')
  resolveNew(response('新结果')); await flush()
  expect(document.body.textContent).toContain('新结果')
})

