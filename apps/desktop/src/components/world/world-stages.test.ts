// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import type { WorldMapView } from '@nenochat/shared'
import { worldApi } from '@/api/world'
import WorldProperties from './WorldProperties.vue'
let app: App | undefined
afterEach(() => { app?.unmount(); document.body.innerHTML = ''; vi.restoreAllMocks() })
it('shows the next property action beside its stage and does not offer opening an expired lease', async () => {
  vi.spyOn(worldApi, 'properties').mockResolvedValue({ properties: [], worldNow: 100, claims: [
    { id: 'one', name: '咖啡店', mode: 'buyout', businessId: null, proposal: { name: '方案', openMinute: 0, closeMinute: 60, products: [] } },
    { id: 'two', name: '花店', mode: 'rent', leaseEndAt: 50, amount: 5, period: 'daily', businessId: null, proposal: { name: '方案', openMinute: 0, closeMinute: 60, products: [] } },
  ] } as unknown as Awaited<ReturnType<typeof worldApi.properties>>)
  const host = document.createElement('div'); document.body.append(host)
  const map = { world: { id: 'world', currency: '币', tz: 'UTC' }, actors: [] } as unknown as WorldMapView
  app = createApp(WorldProperties, { map }); app.mount(host)
  await new Promise(resolve => setTimeout(resolve, 0)); await nextTick()
  const open = [...host.querySelectorAll('button')].filter(button => button.textContent?.includes('确认开业'))
  expect(open).toHaveLength(1)
  expect(open[0]!.parentElement?.textContent).toContain('待本人确认开业')
  expect(host.textContent).toContain('租约已到期')
  const renew = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('手动续租'))
  expect(renew?.parentElement?.textContent).toContain('租约已到期')
})
import WorldHousehold from './WorldHousehold.vue'
import WorldAppointments from './WorldAppointments.vue'
it('shows household and appointment confirmation stages beside their existing actions', async () => {
  vi.spyOn(worldApi, 'households').mockResolvedValue({ households: [{ id: 'h', home_location_id: 'home', invited_actor_id: 'actor', response: 'pending' }], items: [] } as unknown as Awaited<ReturnType<typeof worldApi.households>>)
  vi.spyOn(worldApi, 'appointments').mockResolvedValue({ appointments: [{ id: 'a', title: '见面', status: 'draft', targetAt: 1000, tz: 'UTC', invitedActorId: 'actor' }] } as unknown as Awaited<ReturnType<typeof worldApi.appointments>>)
  const host = document.createElement('div'); document.body.append(host)
  const map = { world: { id: 'world' }, actors: [{ id: 'actor', name: '小禾' }], locations: [{ id: 'home', name: '家' }] } as unknown as WorldMapView
  app = createApp(WorldHousehold, { map, items: [] }); app.mount(host)
  await new Promise(resolve => setTimeout(resolve, 0)); await nextTick()
  const withdraw = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('撤回邀请'))
  expect(withdraw?.parentElement?.textContent).toContain('等待角色回应')
  app.unmount(); app = undefined; host.innerHTML = ''
  app = createApp(WorldAppointments, { worldId: 'world', actors: [] }); app.mount(host)
  await new Promise(resolve => setTimeout(resolve, 0)); await nextTick()
  const confirm = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('确认并发送'))
  expect(confirm?.parentElement?.textContent).toContain('待本人确认')
})

