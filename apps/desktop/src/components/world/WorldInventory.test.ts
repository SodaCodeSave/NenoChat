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
  expect(host.textContent).toContain('小林'); expect(host.textContent).not.toContain('远方')
  const select = host.querySelector('select')!; select.value = 'near'; select.dispatchEvent(new Event('change')); await nextTick()
  action.mockResolvedValue({ summary: '赠送成功' })
  button('确认').click(); await nextTick(); await nextTick()
  expect(action).toHaveBeenCalledOnce()
  expect(action.mock.calls[0][1]).toMatchObject({ itemKey: 'bread', action: 'give', targetActorId: 'near', quantity: 1 })
  expect(host.textContent).toContain('赠送成功')
})
