// @vitest-environment happy-dom
import { createApp, h, nextTick } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import WorldUpcomingPlan from './WorldUpcomingPlan.vue'

const api = vi.hoisted(() => ({ appointments: vi.fn(), clock: vi.fn() }))
vi.mock('@/api/world', () => ({ worldApi: api }))

describe('近期计划', () => {
  it('按服务器世界时间只展示最近的有效计划并链接到地图', async () => {
    const base = { tz: 'UTC', status: 'confirmed', invitedActorId: null, response: null, due: false }
    api.clock.mockResolvedValue({ clock: { worldNow: 1000 } })
    api.appointments.mockResolvedValue({ appointments: [
      { ...base, id: 'past', title: '过去', targetAt: 999 },
      { ...base, id: 'due', title: '到期', targetAt: 1001, due: true },
      { ...base, id: 'draft', title: '草稿', targetAt: 1002, status: 'draft' },
      { ...base, id: 'pending', title: '待接受', targetAt: 1003, invitedActorId: 'a', response: 'pending' },
      { ...base, id: 'declined', title: '拒绝', targetAt: 1004, invitedActorId: 'a', response: 'declined' },
      { ...base, id: 'later', title: '更晚', targetAt: 3000 },
      { ...base, id: 'next', title: '见面', targetAt: 2000, invitedActorId: 'a', response: 'accepted' },
    ] })
    const host = document.createElement('div')
    const app = createApp({ render: () => h(WorldUpcomingPlan, { worldId: 'town', worldName: '小镇' }) })
    app.component('RouterLink', { props: ['to'], template: '<a :href="to"><slot /></a>' })
    app.mount(host)
    try {
      await new Promise((resolve) => setTimeout(resolve, 0))
      await nextTick()
      expect(host.textContent).toContain('见面')
      expect(host.textContent).not.toContain('更晚')
      expect(host.querySelectorAll('a')).toHaveLength(1)
      expect(host.querySelector('a')?.getAttribute('href')).toBe('/world/town')
    } finally { app.unmount() }
  })
})
