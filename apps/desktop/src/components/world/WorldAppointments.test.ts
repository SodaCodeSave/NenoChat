// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import WorldAppointments from './WorldAppointments.vue'

const api = vi.hoisted(() => ({ appointments: vi.fn(), rescheduleAppointment: vi.fn() }))
vi.mock('@/api/world', () => ({ worldApi: api }))

afterEach(() => { document.body.innerHTML = ''; vi.resetAllMocks() })

it('submits a new world time and reloads the draft', async () => {
  api.appointments.mockResolvedValue({ appointments: [{ id: 'plan', title: '见面', targetAt: Date.UTC(2026, 0, 1, 10), tz: 'UTC', status: 'confirmed', invitedActorId: 'ai', response: 'accepted', due: false }] })
  api.rescheduleAppointment.mockResolvedValue({ ok: true })
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp(WorldAppointments, { worldId: 'world', actors: [] })
  app.mount(host)
  await new Promise((resolve) => setTimeout(resolve, 0))
  const edit = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '修改时间')!
  edit.click()
  await nextTick()
  const input = host.querySelector<HTMLInputElement>('[aria-label="修改世界时间"]')!
  input.value = '12:30'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(api.rescheduleAppointment).toHaveBeenCalledWith('world', 'plan', '12:30')
  expect(api.appointments).toHaveBeenCalledTimes(2)
  app.unmount()
})
