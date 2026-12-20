// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { ApiError } from '@/api/http'
import { worldActionError } from './world-action-error'
import WorldAppointments from './WorldAppointments.vue'
import { worldApi } from '@/api/world'

let app: App | undefined
afterEach(() => { app?.unmount(); document.body.innerHTML = ''; vi.restoreAllMocks() })
describe('World action errors', () => {
  it('maps known reasons and safe codes without displaying unknown server text', () => {
    expect(worldActionError(new ApiError('CONFLICT', '玩家余额不足', 409))).toContain('余额不足')
    expect(worldActionError(new ApiError('TOKEN_EXPIRED', 'secret', 401))).toContain('重新登录')
    expect(worldActionError(new ApiError('INTERNAL', '玩家余额不足', 500))).not.toContain('余额不足')
    expect(worldActionError(new ApiError('CONFLICT', 'token=secret', 409))).not.toContain('secret')
    expect(worldActionError(new Error('stack secret'))).not.toContain('secret')
  })
  it('keeps appointment inputs after a failed submission', async () => {
    vi.spyOn(worldApi, 'appointments').mockResolvedValue({ appointments: [] })
    const targetAt = Date.UTC(2026, 0, 1, 12, 30)
    vi.spyOn(worldApi, 'previewAppointment').mockResolvedValue({ targetAt, worldNow: Date.UTC(2026, 0, 1, 10), tz: 'UTC' })
    const create = vi.spyOn(worldApi, 'createAppointment').mockRejectedValue(new ApiError('CONFLICT', 'token=secret', 409))
    const host = document.createElement('div'); document.body.append(host)
    app = createApp(WorldAppointments, { worldId: 'world', actors: [] }); app.mount(host)
    await nextTick()
    const title = host.querySelector<HTMLInputElement>('input[aria-label="计划内容"]')!
    const time = host.querySelector<HTMLInputElement>('input[aria-label="世界时间"]')!
    title.value = '约见'; title.dispatchEvent(new Event('input'))
    time.value = '12:30'; time.dispatchEvent(new Event('input'))
    await vi.waitFor(() => expect(host.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(false))
    host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await new Promise(resolve => setTimeout(resolve, 0)); await nextTick()
    expect(create).toHaveBeenCalledWith('world', { title: '约见', hhmm: '12:30', invitedActorId: undefined, expectedTargetAt: targetAt })
    expect(title.value).toBe('约见'); expect(time.value).toBe('12:30')
    expect(host.textContent).toContain('操作未完成'); expect(host.textContent).not.toContain('secret')
  })
})
