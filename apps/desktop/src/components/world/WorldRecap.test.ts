// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, type App } from 'vue'
import type { WorldMapView, WorldEventView } from '@nenochat/shared'
import WorldRecap from './WorldRecap.vue'

let app: App | undefined
let host: HTMLDivElement
const event = (kind: string, createdAt: number, actorName = '小禾'): WorldEventView => ({
  id: `${kind}-${createdAt}`, kind, createdAt, actorName, summary: '私密内容',
})
function mount(events: WorldEventView[], serverId = 'server', userId = 'user', worldId = 'world') {
  host = document.createElement('div')
  document.body.append(host)
  const map = { world: { id: worldId, ownerId: userId }, recentEvents: events, locations: [{ id: 'cafe', name: '河岸咖啡' }] } as unknown as WorldMapView
  app = createApp(WorldRecap, { map, serverId, userId })
  app.mount(host)
  return host.textContent ?? ''
}
function close() { app?.unmount(); app = undefined; host?.remove() }
beforeEach(() => { localStorage.clear(); vi.useFakeTimers(); vi.setSystemTime(1000) })
afterEach(() => { close(); vi.useRealTimers() })

describe('WorldRecap', () => {
  it('baselines the first visit and shows at most three safe new events on reopening', () => {
    expect(mount([event('roam', 900)])).toBe('')
    close()
    vi.setSystemTime(2000)
    const text = mount([event('talk', 1950), event('roam', 1900), event('commute', 1800), event('roam', 1700), event('roam', 1600), event('gossip', 1500), event('roam', 900)])
    expect(text).toContain('离开期间发生了什么')
    expect(text.match(/小禾/g)).toHaveLength(3)
    expect(text).not.toContain('私密内容')
    close()
    vi.setSystemTime(3000)
    expect(mount([event('roam', 1900)])).toBe('')
  })

  it('offers an interactive location only for supported public map events', () => {
    mount([]); close(); vi.setSystemTime(2000)
    mount([{ ...event('roam', 1500), locationId: 'cafe' }, { ...event('talk', 1600), locationId: 'cafe' }])
    expect(host.querySelectorAll('details')).toHaveLength(1)
    expect(host.querySelector('details p')?.textContent).toContain('河岸咖啡')
  })

  it('isolates server, account and world cursors', () => {
    mount([]); close(); vi.setSystemTime(2000)
    expect(mount([event('roam', 1500)], 'other')).toBe(''); close()
    expect(mount([event('roam', 1500)], 'server', 'other')).toBe(''); close()
    expect(mount([event('roam', 1500)], 'server', 'user', 'other')).toBe(''); close()
    expect(mount([event('roam', 1500)])).toContain('出门走了走')
  })

  it('does not move the cursor backwards or show future events', () => {
    mount([]); close(); vi.setSystemTime(500)
    expect(mount([event('roam', 700)])).toBe(''); close()
    vi.setSystemTime(2000)
    expect(mount([event('roam', 700), event('commute', 1500), event('roam', 2500)])).toContain('去上班了')
    expect(host.textContent).not.toContain('出门走了走')
  })
})
