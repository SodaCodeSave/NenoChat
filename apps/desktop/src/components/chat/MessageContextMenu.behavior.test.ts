// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import MessageContextMenu from './MessageContextMenu.vue'

vi.mock('@/stores/ui', () => ({ useUiStore: () => ({ isMobile: true }) }))
let app: App
let host: HTMLElement
const close = vi.fn()
const failed = vi.fn()
const copied = vi.fn()
beforeEach(() => {
  vi.useFakeTimers()
  close.mockReset(); failed.mockReset(); copied.mockReset()
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false }) })
  host = document.createElement('div'); document.body.appendChild(host)
  app = createApp({ render: () => h(MessageContextMenu, { message: { id: 'a', content: 'hello' } as never, x: 0, y: 0, isOwn: false, canPin: false, canEdit: false, onClose: close, onCopyFailed: failed, onCopied: copied }) })
  app.mount(host)
})
afterEach(() => { app.unmount(); host.remove(); document.documentElement.removeAttribute('data-reduce-motion'); vi.useRealTimers() })
function button(text: string): HTMLButtonElement {
  return Array.from(document.body.querySelectorAll('button')).find(el => el.textContent?.includes(text))!
}
describe('消息菜单', () => {
  it('退场立即解除面板和遮罩的指针拦截，结束后关闭', async () => {
    button('取消').click(); await nextTick()
    const scrim = document.querySelector<HTMLElement>('.bg-\\[var\\(--scrim\\)\\]')!
    expect(scrim.classList.contains('pointer-events-none')).toBe(true)
    expect(button('复制文本').parentElement?.classList.contains('pointer-events-none')).toBe(true)
    expect(close).not.toHaveBeenCalled()
    vi.advanceTimersByTime(150); expect(close).toHaveBeenCalledOnce()
  })
  it('减少动效时立即关闭', () => {
    document.documentElement.dataset.reduceMotion = 'true'
    button('取消').click(); expect(close).toHaveBeenCalledOnce()
  })
  it('剪贴板失败只报告失败', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } })
    button('复制文本').click(); await Promise.resolve(); await nextTick()
    expect(failed).toHaveBeenCalledOnce(); expect(copied).not.toHaveBeenCalled()
  })
})
