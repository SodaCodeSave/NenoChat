// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import WorldInventory from './WorldInventory.vue'
const action = vi.hoisted(() => vi.fn())
vi.mock('@/api/world', () => ({ worldApi: { inventoryAction: action } }))
let app: App | undefined
afterEach(() => { app?.unmount(); document.body.innerHTML = ''; vi.clearAllMocks() })
it('要求选择同地点对象并确认后才发送赠送请求', async () => {
  const host = document.createElement('div'); document.body.appendChild(host)
  app = createApp(WorldInventory, { worldId: 'w', items: [{ key: 'bread', name: '面包', kind: 'food', quantity: 2 }], map: { actors: [{ id: 'self', isSelf: true, locationId: 'a' }, { id: 'near', name: '小林', locationId: 'a' }, { id: 'far', name: '远方', locationId: 'b' }] } })
  app.mount(host)
  const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!
  button('赠送').click(); await nextTick()
  expect(action).not.toHaveBeenCalled()
  expect(host.textContent).toContain('选择同地点的人')
  const trigger = [...host.querySelectorAll('[role="combobox"]')]
    .find((element) => element.getAttribute('aria-label') === '赠送对象') as HTMLElement
  trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); await nextTick()
  const option = [...document.body.querySelectorAll('[role="option"]')]
    .find((element) => element.textContent?.trim() === '小林')!
  option.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
  option.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }))
  await nextTick(); await nextTick()
  const note = host.querySelector('textarea')!
  note.value = '  给你的礼物  '
  note.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  expect(action).not.toHaveBeenCalled()
  action.mockResolvedValue({ summary: '赠送成功' })
  button('确认').click(); await nextTick(); await nextTick()
  expect(action).toHaveBeenCalledOnce()
  expect(action.mock.calls[0][1]).toMatchObject({ itemKey: 'bread', action: 'give', targetActorId: 'near', quantity: 1, note: '给你的礼物' })
  expect(host.textContent).toContain('赠送成功')
})
