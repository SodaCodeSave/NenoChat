// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import WorldAgreements from './WorldAgreements.vue'
const api = vi.hoisted(() => ({ agreements: vi.fn(), createAgreement: vi.fn(), revokeAgreement: vi.fn() }))
vi.mock('@/api/world', () => ({ worldApi: api }))
afterEach(() => { document.body.innerHTML = ''; vi.clearAllMocks() })
it('显示待回应状态并允许撤回', async () => {
  api.agreements.mockResolvedValue({ agreements: [{ id: 'a', actorId: 'role', kind: 'ritual', text: '晚间散步', response: 'pending' }] })
  api.revokeAgreement.mockResolvedValue({ ok: true })
  const host = document.createElement('div'); document.body.appendChild(host)
  const app = createApp(WorldAgreements, { worldId: 'w', actors: [{ id: 'role', name: '小林' }] }); app.mount(host)
  await new Promise((resolve) => setTimeout(resolve, 0)); await nextTick()
  expect(host.textContent).toContain('小林 · 仪式 · 晚间散步 · 等待回应')
  const button = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('撤回'))!
  button.click(); await new Promise((resolve) => setTimeout(resolve, 0))
  expect(api.revokeAgreement).toHaveBeenCalledWith('w', 'a')
  app.unmount()
})
