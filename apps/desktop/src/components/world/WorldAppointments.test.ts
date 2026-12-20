// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import WorldAppointments from './WorldAppointments.vue'
import { ApiError } from '@/api/http'

const api = vi.hoisted(() => ({ appointments: vi.fn(), createAppointment: vi.fn(), rescheduleAppointment: vi.fn(), previewAppointment: vi.fn(), appointmentAction: vi.fn() }))
vi.mock('@/api/world', () => ({ worldApi: api }))

afterEach(() => { document.body.innerHTML = ''; vi.resetAllMocks() })

it('submits a new world time and reloads the draft', async () => {
  api.appointments.mockResolvedValue({ appointments: [{ id: 'plan', title: '见面', targetAt: Date.UTC(2026, 0, 1, 10), tz: 'UTC', status: 'confirmed', invitedActorId: 'ai', response: 'accepted', due: false }] })
  api.rescheduleAppointment.mockResolvedValue({ ok: true })
  api.previewAppointment.mockResolvedValue({ targetAt: Date.UTC(2026, 0, 1, 12, 30), worldNow: Date.UTC(2026, 0, 1, 10), tz: 'UTC' })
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
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(host.textContent).toContain('预计世界日期')
  input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(api.rescheduleAppointment).toHaveBeenCalledWith('world', 'plan', '12:30', Date.UTC(2026, 0, 1, 12, 30))
  expect(api.appointments).toHaveBeenCalledTimes(2)
  app.unmount()
})


it('shows expired invitations and archives completed plans without a due reminder', async () => {
  api.appointments.mockResolvedValue({ appointments: [
    { id: 'stale', title: '旧邀请', targetAt: Date.UTC(2026, 0, 1), tz: 'UTC', status: 'confirmed', invitedActorId: 'ai', response: 'pending', due: false, expired: true, completed: false },
    { id: 'done', title: '完成的事', targetAt: Date.UTC(2026, 0, 1), tz: 'UTC', status: 'confirmed', invitedActorId: null, response: null, due: false, expired: false, completed: true },
  ] })
  const host = document.createElement('div'); document.body.appendChild(host)
  const app = createApp(WorldAppointments, { worldId: 'world', actors: [] }); app.mount(host)
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(host.textContent).toContain('邀请已过期')
  expect(host.textContent).toContain('修改时间')
  expect(host.textContent).toContain('已完成（1）')
  expect(host.textContent).not.toContain('项已到时间')
  app.unmount()
})

it('blocks an unpreviewed form submit and preserves creation on an older server', async () => {
  api.appointments.mockResolvedValue({ appointments: [] })
  api.createAppointment.mockResolvedValue({ id: 'plan' })
  api.previewAppointment.mockRejectedValue(new ApiError('NOT_FOUND', 'not found', 404))
  const host = document.createElement('div'); document.body.appendChild(host)
  const app = createApp(WorldAppointments, { worldId: 'world', actors: [] }); app.mount(host)
  const form = host.querySelector('form')!
  const input = host.querySelector<HTMLInputElement>('[aria-label="世界时间"]')!
  input.value = '12:00'; input.dispatchEvent(new Event('input', { bubbles: true }))
  const title = host.querySelector<HTMLInputElement>('[aria-label="计划内容"]')!
  title.value = '散步'; title.dispatchEvent(new Event('input', { bubbles: true }))
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  expect(api.createAppointment).not.toHaveBeenCalled()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(host.textContent).toContain('未提供日期预览')
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(api.createAppointment).toHaveBeenCalledWith('world', { title: '散步', hhmm: '12:00', invitedActorId: undefined, expectedTargetAt: undefined })
  app.unmount()
})
