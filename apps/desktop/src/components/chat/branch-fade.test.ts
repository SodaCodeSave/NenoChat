// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { fadeVisibleBranch } from './branch-fade'
afterEach(() => vi.useRealTimers())
it('只在显式切换时淡入已显示的目标；重新挂载不重播', () => {
  vi.useFakeTimers()
  const root = document.createElement('div')
  root.innerHTML = '<div data-message-id="a"><div data-message-content></div></div><div data-message-id="b"><div data-message-content></div></div>'
  const [a, b] = root.querySelectorAll<HTMLElement>('[data-message-content]')
  expect(a!.classList.contains('animate-fade-in')).toBe(false)
  fadeVisibleBranch(root, 'b', false)
  expect(a!.classList.contains('animate-fade-in')).toBe(false)
  expect(b!.classList.contains('animate-fade-in')).toBe(true)
  vi.advanceTimersByTime(160)
  expect(b!.classList.contains('animate-fade-in')).toBe(false)
  const clone = b!.cloneNode(true) as HTMLElement
  expect(clone.classList.contains('animate-fade-in')).toBe(false)
  fadeVisibleBranch(root, 'a', true)
  expect(a!.classList.contains('animate-fade-in')).toBe(false)
})
