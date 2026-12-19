// @vitest-environment happy-dom
import { createApp, h, nextTick, ref, type App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ConversationSearchPanel from './ConversationSearchPanel.vue'
import ConversationAttachments from './ConversationAttachments.vue'

const { query, attachments } = vi.hoisted(() => ({ query: vi.fn(), attachments: vi.fn() }))
vi.mock('@/api/search', () => ({ searchApi: { query } }))
vi.mock('@/api/endpoints', () => ({ messageApi: { attachments } }))

let app: App
let host: HTMLElement
const pause = async () => {
  await Promise.resolve()
  await Promise.resolve()
  await nextTick()
}
beforeEach(() => {
  vi.resetAllMocks()
  host = document.createElement('div')
  document.body.appendChild(host)
})
afterEach(() => {
  app?.unmount()
  host.remove()
  vi.useRealTimers()
})

function findButton(label: string): HTMLButtonElement {
  return Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.includes(label))!
}

describe('会话历史查找', () => {
  it('显示有日期的安全摘要，点任一命中通过现有 jump 入口导航', async () => {
    vi.useFakeTimers()
    const jump = vi.fn()
    query.mockResolvedValue({ messages: [
      { message: { id: 'late', seq: 3, senderType: 'ai', content: '又下雨了', createdAt: Date.UTC(2025, 0, 3) } },
      { message: { id: 'early', seq: 1, senderType: 'user', content: '<img src=x>下雨了去散步', createdAt: Date.UTC(2025, 0, 1) }, senderName: '好友' },
    ] })
    app = createApp({ render: () => h(ConversationSearchPanel, { open: true, conversationId: 'one', onJump: jump }) })
    app.mount(host)
    const input = host.querySelector('input')!
    input.value = '下雨'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    await vi.advanceTimersByTimeAsync(230)
    const results = host.querySelector('[aria-label="搜索结果"]')!
    expect(results.querySelectorAll('li')).toHaveLength(2)
    expect(results.textContent).toContain('2025')
    expect(results.textContent).toContain('<img src=x>')
    expect(results.querySelector('img')).toBeNull()
    expect(results.querySelector('mark')?.textContent).toBe('下雨')
    findButton('散步').click()
    expect(jump).toHaveBeenLastCalledWith('early')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))
    expect(jump).toHaveBeenLastCalledWith('late')
  })

  it('搜索结果有下一页时标明不完整并加载更早命中', async () => {
    vi.useFakeTimers()
    const hit = (id: string, seq: number) => ({ message: { id, seq, content: '关键词' + id, createdAt: 1 } })
    query.mockResolvedValueOnce({ messages: [hit('new', 51)], nextBeforeSeq: 51 })
      .mockResolvedValueOnce({ messages: [hit('old', 2)], nextBeforeSeq: null })
    const jump = vi.fn()
    app = createApp({ render: () => h(ConversationSearchPanel, { open: true, conversationId: 'one', onJump: jump }) })
    app.mount(host)
    const input = host.querySelector('input')!
    input.value = '关键词'; input.dispatchEvent(new Event('input'))
    await vi.advanceTimersByTimeAsync(230)
    expect(host.textContent).toContain('当前结果不完整')
    findButton('加载更早').click(); await pause()
    expect(query).toHaveBeenLastCalledWith('关键词', 'messages', 50, 'one', 51)
    expect(host.textContent).toContain('关键词old')
    expect(host.textContent).not.toContain('当前结果不完整')
    findButton('关键词old').click()
    expect(jump).toHaveBeenCalledWith('old')
  })

  it('附件目录按页加载，不抢先下载原图，可预览或跳回老消息', async () => {
    const jump = vi.fn()
    const item = { id: 'picture', kind: 'image', filename: '雨天.png', url: 'https://fixture.invalid/image', size: 2, mime: 'image/png' }
    attachments.mockResolvedValueOnce({ groups: [{ messageId: 'recent', createdAt: 10, attachments: [item] }], nextBefore: 99 })
    attachments.mockResolvedValueOnce({ groups: [{ messageId: 'old', createdAt: 9, attachments: [{ ...item, id: 'file', kind: 'file', filename: '早年的资料.txt' }] }], nextBefore: null })
    app = createApp({ render: () => h(ConversationAttachments, { conversationId: 'one', onJump: jump }) })
    app.mount(host)
    await pause()
    expect(host.querySelector('img')).toBeNull()
    findButton('预览图片').click()
    await nextTick()
    expect(host.querySelector('img')?.src).toBe(item.url)
    findButton('加载更早').click()
    await pause()
    expect(attachments).toHaveBeenLastCalledWith('one', 99, expect.any(AbortSignal))
    expect(host.textContent).toContain('早年的资料.txt')
    const jumps = [...host.querySelectorAll('button')].filter((button) => button.textContent?.includes('跳到原消息'))
    jumps.at(-1)?.click()
    expect(jump).toHaveBeenLastCalledWith('old')
  })

  it('切换会话后丢弃迟到的旧目录响应', async () => {
    let deliver: (page: unknown) => void = () => {}
    attachments.mockImplementationOnce(() => new Promise((resolve) => { deliver = resolve }))
    attachments.mockResolvedValueOnce({ groups: [], nextBefore: null })
    const id = ref('first')
    app = createApp({ render: () => h(ConversationAttachments, { conversationId: id.value }) })
    app.mount(host)
    id.value = 'second'
    await pause()
    expect(attachments.mock.calls[0][2].aborted).toBe(true)
    deliver({ groups: [{ messageId: 'hidden', createdAt: 1, attachments: [{ id: 'x', filename: '旧会话秘密' }] }], nextBefore: null })
    await pause()
    expect(host.textContent).not.toContain('旧会话秘密')
    expect(host.textContent).toContain('还没有图片或文件')
  })
})

it('输入法确认键不会跳转搜索结果', async () => {
  vi.useFakeTimers()
  const jump = vi.fn()
  query.mockResolvedValue({ messages: [{ message: { id: 'one', seq: 1, content: '测试', createdAt: 1 } }] })
  app = createApp({ render: () => h(ConversationSearchPanel, { open: true, conversationId: 'one', onJump: jump }) })
  app.mount(host)
  const input = host.querySelector('input')!
  input.value = '测试'; input.dispatchEvent(new Event('input'))
  await vi.advanceTimersByTimeAsync(230)
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, cancelable: true }))
  expect(jump).not.toHaveBeenCalled()
})
