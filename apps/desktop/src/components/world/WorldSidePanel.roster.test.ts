// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { createApp } from 'vue'
import WorldSidePanel from './WorldSidePanel.vue'

it('keeps the complete roster accessible, including the local player', () => {
  const actors = Array.from({ length: 12 }, (_, i) => ({ id: `a${i}`, name: `居民${i}`, isSelf: i === 0, locationId: 'p', locationName: '广场', role: '', activity: '' }))
  const host = document.createElement('div')
  const app = createApp(WorldSidePanel, { map: { world: { currency: '币' }, actors, businesses: [], recentEvents: [] } as never, schedule: [], sessions: [], jobs: [] })
  app.mount(host)
  expect(host.textContent).toContain('镇上的人（12）')
  expect(host.textContent).toContain('居民0')
  expect(host.textContent).toContain('居民11')
  app.unmount()
})
