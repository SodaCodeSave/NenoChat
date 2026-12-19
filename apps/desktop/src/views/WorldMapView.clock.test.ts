// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { ApiError } from '@/api/http'
import type { WorldClockSnapshot } from '@/api/world'
import { BRAND_AVATAR_SRC } from '@nenochat/shared'
import WorldMapView from './WorldMapView.vue'

const mocks = vi.hoisted(() => ({
  clock: vi.fn(),
  updateClock: vi.fn(),
  jumpClock: vi.fn(),
  previewClock: vi.fn(),
  map: vi.fn(),
  updateHousing: vi.fn(),
  inventory: vi.fn(),
  transactions: vi.fn(),
  jobs: vi.fn(),
  schedule: vi.fn(),
  move: vi.fn(async () => ({})),
}))
vi.mock('@/api/world', () => ({
  worldApi: {
    ...mocks,

  },
}))
vi.mock('@/components/world/WorldSidePanel.vue', () => ({ default: { template: '<div />' } }))

const now = Date.UTC(2026, 11, 19, 10, 23)
const real: WorldClockSnapshot = {
  mode: 'real', rate: 1, tz: 'UTC', worldNow: now, serverNow: now, dayKey: '2026-12-19', hhmm: '10:23',
}
const virtual = { ...real, mode: 'virtual' } as const satisfies WorldClockSnapshot

let app: App | undefined
let host: HTMLDivElement
let router: Router

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

async function mount() {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/world/:worldId', component: WorldMapView }],
  })
  await router.push('/world/river')
  await router.isReady()
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({ template: '<RouterView />' }).use(createPinia()).use(router)
  app.mount(host)
  await flush()
}

function button(label: string, root: ParentNode = document.body): HTMLButtonElement {
  const found = Array.from(root.querySelectorAll('button')).find((element) =>
    element.getAttribute('aria-label') === label || element.textContent?.trim() === label)
  if (!found) throw new Error('Button not found: ' + label)
  return found
}

async function chooseSelect(root: ParentNode, label: string, optionLabel: string): Promise<HTMLElement> {
  const trigger = [...root.querySelectorAll('[role="combobox"]')]
    .find((element) => element.getAttribute('aria-label') === label) as HTMLElement | undefined
  if (!trigger) throw new Error('Select not found: ' + label)
  trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
  await nextTick()
  const option = [...document.body.querySelectorAll('[role="option"]')]
    .find((element) => element.textContent?.trim() === optionLabel)
  if (!option) throw new Error('Option not found: ' + optionLabel)
  option.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
  option.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }))
  await nextTick()
  await nextTick()
  return trigger
}

async function open() {
  button('世界时间设置', host).click()
  await flush()
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')
  if (!dialog) throw new Error('Clock dialog did not open')
  return dialog
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.map.mockImplementation(async (id: string) => ({
    map: {
      world: { id, name: id },
      clock: { hhmm: '10:23', label: '10:23' },
      actors: [],
      locations: [],
      businesses: [],
    },
  }))
  mocks.inventory.mockResolvedValue({ items: [] })
  mocks.transactions.mockResolvedValue({ transactions: [] })
  mocks.jobs.mockResolvedValue({ jobs: [] })
  mocks.schedule.mockResolvedValue({ schedule: [], sessions: [] })
  mocks.clock.mockResolvedValue({ clock: real })
  mocks.previewClock.mockImplementation(async (_id: string, time: string) => ({ preview: { target: { dayKey: '2026-12-20', hhmm: time, tz: 'UTC' }, changes: ['咖啡店开门'], omitted: 0 } }))
})
afterEach(async () => {
  app?.unmount()
  app = undefined
  host?.remove()
  await nextTick()
})

describe('World map clock entry', () => {
  it('shows the map while inventory is pending and reports a separate failure', async () => {
    mocks.inventory.mockImplementation(() => new Promise(() => {}))
    mocks.schedule.mockRejectedValueOnce(new Error('offline'))
    await mount()
    expect(host.querySelector('[aria-label="城市地图"]')).not.toBeNull()
    expect(host.textContent).not.toContain('正在读取城市')
    expect(host.textContent).toContain('排班读取失败')
    button('重试', host).click()
    await flush()
    expect(host.textContent).not.toContain('排班读取失败')
  })

  it('ignores a late map response after changing worlds', async () => {
    let resolve!: (value: unknown) => void
    mocks.map.mockImplementationOnce(() => new Promise((done) => { resolve = done }))
    await mount()
    await router.push('/world/other')
    await flush()
    resolve({ map: { world: { id: 'river', name: '旧世界' }, clock: { hhmm: '10:23' }, actors: [], locations: [], businesses: [] } })
    await flush()
    expect(host.textContent).toContain('other')
    expect(host.textContent).not.toContain('旧世界')
  })

  it('offers an accessible mobile disclosure for city details', async () => {
    await mount()
    const toggle = button('查看城市详情', host)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('aria-controls')).toBe('world-details')
    expect(host.querySelector('#world-details')?.classList.contains('hidden')).toBe(true)
    toggle.click()
    await nextTick()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(host.querySelector('#world-details')?.classList.contains('hidden')).toBe(false)
  })
  it('switches mode and rate, previews tomorrow and actually jumps and refreshes map', async () => {
    await mount()
    const dialog = await open()
    expect(dialog.textContent).toContain('世界时间')
    expect(dialog.textContent).toContain('10:23')
    expect(button('现实时间', dialog).getAttribute('aria-pressed')).toBe('true')
    expect(dialog.querySelector('input[type=time]')).toBeNull()

    mocks.updateClock.mockResolvedValueOnce({ clock: virtual })
    button('虚拟时间', dialog).click()
    await flush()
    expect(mocks.updateClock).toHaveBeenNthCalledWith(1, 'river', { mode: 'virtual' })
    expect(button('虚拟时间', dialog).getAttribute('aria-pressed')).toBe('true')

    mocks.updateClock.mockResolvedValueOnce({ clock: { ...virtual, rate: 0 } })
    const select = await chooseSelect(dialog, '流速', '暂停')
    await flush()
    expect(mocks.updateClock).toHaveBeenNthCalledWith(2, 'river', { rate: 0 })
    expect(select.textContent).toContain('暂停')

    const input = dialog.querySelector<HTMLInputElement>('input[type=time]')!
    input.value = '10:23'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(button('跳到此时', dialog).disabled).toBe(true)

    button('清晨', dialog).click()
    await flush()
    expect(dialog.textContent).toContain('2026-12-20 06:00')
    expect(dialog.textContent).toContain('咖啡店开门')
    const jumped = { ...virtual, rate: 0, worldNow: Date.UTC(2026, 11, 20, 6), dayKey: '2026-12-20', hhmm: '06:00' }
    mocks.jumpClock.mockResolvedValue({ clock: jumped })
    button('跳到此时', dialog).click()
    await flush()
    expect(mocks.jumpClock).toHaveBeenCalledWith('river', { hhmm: '06:00' })
    expect(dialog.textContent).toContain('已前进到 06:00')
    expect(host.querySelector('[data-world-clock-time]')?.textContent).toBe('06:00')
    expect(mocks.map).toHaveBeenCalledTimes(4)
  })

  it('ignores stale previews after the selected time changes', async () => {
    mocks.clock.mockResolvedValue({ clock: { ...virtual, rate: 0 } })
    let resolveFirst!: (value: unknown) => void
    mocks.previewClock.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve }))
    await mount()
    const dialog = await open()
    button('清晨', dialog).click()
    await nextTick()
    button('中午', dialog).click()
    await flush()
    expect(dialog.textContent).toContain('2026-12-20 12:00')
    resolveFirst({ preview: { target: { dayKey: '2026-12-21', hhmm: '06:00', tz: 'UTC' }, changes: ['过期结果'], omitted: 0 } })
    await flush()
    expect(dialog.textContent).not.toContain('过期结果')
    expect(dialog.textContent).toContain('2026-12-20 12:00')
  })

  it('shows an explicit old-server reason while keeping the actual map time', async () => {
    mocks.clock.mockRejectedValue(new ApiError('NOT_FOUND', 'not found', 404))
    await mount()
    const dialog = await open()
    expect(dialog.textContent).toContain('请更新服务端')
    expect(host.querySelector('[data-world-clock-time]')?.textContent).toBe('10:23')
    expect(dialog.querySelector('input[type=time]')).toBeNull()
    expect(mocks.map).toHaveBeenCalledTimes(1)
  })

  it('keeps the last confirmed rate after a write fails', async () => {
    mocks.clock.mockResolvedValue({ clock: { ...virtual, rate: 4 } })
    mocks.updateClock.mockRejectedValue(new Error('offline'))
    await mount()
    const dialog = await open()
    const select = await chooseSelect(dialog, '流速', '8×')
    await flush()
    expect(select.textContent).toContain('4×')
    expect(dialog.querySelector('[role=alert]')?.textContent).toContain('未确认时间是否已更改')
    expect(select.hasAttribute('disabled')).toBe(true)
    button('重新读取', dialog).click()
    await flush()
    expect(select.hasAttribute('disabled')).toBe(false)
    expect(mocks.map).toHaveBeenCalledTimes(1)
  })

  it('refreshes the map when reading after a timeout confirms a jump already occurred', async () => {
    mocks.clock.mockResolvedValue({ clock: { ...virtual, rate: 0 } })
    mocks.jumpClock.mockRejectedValue(new Error('timeout after commit'))
    await mount()
    const dialog = await open()
    button('中午', dialog).click()
    await nextTick()
    button('跳到此时', dialog).click()
    await flush()
    expect(button('跳到此时', dialog).disabled).toBe(true)
    mocks.clock.mockResolvedValue({
      clock: { ...virtual, rate: 0, worldNow: Date.UTC(2026, 11, 19, 12), hhmm: '12:00' },
    })
    button('重新读取', dialog).click()
    await flush()
    expect(host.querySelector('[data-world-clock-time]')?.textContent).toBe('12:00')
    expect(mocks.jumpClock).toHaveBeenCalledTimes(1)
    expect(mocks.map).toHaveBeenCalledTimes(2)
  })

  it('uses world timezone and displays the time actually returned if daylight saving skips the picked minute', async () => {
    const beforeGap = Date.UTC(2027, 2, 14, 6, 30)
    const snapshot = { ...virtual, tz: 'America/New_York', rate: 0, worldNow: beforeGap, hhmm: '01:30' }
    mocks.clock.mockResolvedValue({ clock: snapshot })
    mocks.previewClock.mockResolvedValue({ preview: { target: { dayKey: '2027-03-14', hhmm: '03:00', tz: 'America/New_York' }, changes: [], omitted: 0 } })
    await mount()
    const dialog = await open()
    expect(host.querySelector('[data-world-clock-time]')?.textContent).toBe('01:30')
    const input = dialog.querySelector<HTMLInputElement>('input[type=time]')!
    input.value = '02:30'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(dialog.textContent).toContain('2027-03-14 03:00')
    mocks.jumpClock.mockResolvedValue({
      clock: { ...snapshot, worldNow: Date.UTC(2027, 2, 14, 7), hhmm: '03:00' },
    })
    button('跳到此时', dialog).click()
    await flush()
    expect(mocks.jumpClock).toHaveBeenCalledWith('river', { hhmm: '02:30' })
    expect(dialog.textContent).toContain('已前进到 03:00')
    expect(host.querySelector('[data-world-clock-time]')?.textContent).toBe('03:00')
  })

  it('does not apply a write result from a world the user has left', async () => {
    mocks.clock.mockImplementation(async (id: string) => ({ clock: id === 'river' ? virtual : real }))
    let resolve!: (result: { clock: WorldClockSnapshot }) => void
    mocks.jumpClock.mockImplementation(() => new Promise((done) => { resolve = done }))
    await mount()
    const dialog = await open()
    button('中午', dialog).click()
    await nextTick()
    button('跳到此时', dialog).click()
    await router.push('/world/other')
    await flush()
    resolve({ clock: { ...virtual, hhmm: '12:00', worldNow: Date.UTC(2026, 11, 19, 12) } })
    await flush()
    expect(document.body.querySelector('[role=dialog]')).toBeNull()
    expect(mocks.map.mock.calls.map(([id]) => id)).toEqual(['river', 'other'])
    expect(host.querySelector('[data-world-clock-time]')?.textContent).toBe('10:23')
  })
})


it('renders map avatars, initials for missing or failed images, and keeps location focus', async () => {
  mocks.map.mockResolvedValue({ map: {
    world: { id: 'river', name: 'river' }, clock: { hhmm: '10:23' }, businesses: [],
    locations: [{ id: 'place', name: '咖啡店', x: 100, y: 100, w: 200, h: 150, kind: 'public' }],
    actors: [
      { id: 'self', name: '小明', locationId: 'place', kind: 'user', isSelf: true, avatarUrl: '/files/me.png' },
      { id: 'ai', name: '阿青', locationId: 'place', kind: 'ai', isSelf: false, avatarUrl: '/files/ai.png' },
      { id: 'npc', name: '店员', locationId: 'place', kind: 'npc', isSelf: false },
      { id: 'brand', name: 'Neno', locationId: 'place', kind: 'ai', isSelf: false, avatarUrl: BRAND_AVATAR_SRC },
    ],
  } })
  await mount()
  const actors = host.querySelectorAll('.map-dot')
  expect(actors).toHaveLength(4)
  expect(actors[0]!.querySelector('img')?.getAttribute('src')).toContain('/files/me.png')
  expect(actors[0]!.querySelector('circle')).not.toBeNull()
  expect(actors[1]!.querySelector('img')?.getAttribute('src')).toContain('/files/ai.png')
  expect(actors[2]!.textContent).toContain('店')
  expect(actors[3]!.querySelector('.avatar-brand')).not.toBeNull()
  actors[1]!.querySelector('img')!.dispatchEvent(new Event('error'))
  await nextTick()
  expect(actors[1]!.querySelector('img')).toBeNull()
  expect(actors[1]!.textContent).toContain('阿')
  expect(actors[1]!.textContent).toContain('阿青')
  expect(actors[0]!.getAttribute('style')).not.toBe(actors[1]!.getAttribute('style'))
  host.querySelector<SVGElement>('.map-location')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await nextTick()
  expect(host.textContent).toContain('回到全景')
})

it('地图人物住房入口可编辑并提交月租', async () => {
  mocks.map.mockResolvedValue({ map: {
    world: { id: 'river', name: '小镇', currency: '币' }, clock: { hhmm: '10:23' },
    actors: [{ id: 'npc', name: '小林', role: '居民', isSelf: false, locationId: null, homeLocationId: null }],
    locations: [{ id: 'home', name: '公寓', kind: 'home', x: 0, y: 0, w: 10, h: 10 }], businesses: [], recentEvents: [],
  } })
  mocks.updateHousing.mockResolvedValue({ ok: true })
  await mount()
  expect(host.textContent).toContain('住所：未分配')
  button('编辑小林的住房', host).click()
  await nextTick()
  await chooseSelect(host, '住所', '公寓')
  await chooseSelect(host, '居住方式', '租住')
  const rent = host.querySelector<HTMLInputElement>('input[aria-label="月租"]')!
  rent.value = '80'; rent.dispatchEvent(new Event('input')); rent.dispatchEvent(new Event('change'))
  await nextTick()
  host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
  await flush()
  expect(mocks.updateHousing).toHaveBeenCalledWith('river', 'npc', { homeLocationId: 'home', tenure: 'rented', rent: 80, rentPeriod: 'monthly' })
})

describe('World map actor information', () => {
  it('focuses a different valid actor location without moving', async () => {
    mocks.map.mockResolvedValue({ map: {
      world: { id: 'river', name: 'river' }, clock: { hhmm: '10:23' }, businesses: [], recentEvents: [],
      actors: [
        { id: 'self', name: '我', locationId: 'home', isSelf: true, kind: 'user' },
        { id: 'other', name: '小林', locationId: 'cafe', isSelf: false, kind: 'ai' },
        { id: 'same', name: '小王', locationId: 'home', isSelf: false, kind: 'ai' },
      ],
      locations: [{ id: 'home', name: '家', x: 0, y: 0, w: 200, h: 200 }, { id: 'cafe', name: '咖啡店', x: 300, y: 0, w: 200, h: 200 }],
    } })
    await mount()
    host.querySelector<SVGElement>('[aria-label="查看小王的信息"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(host.querySelector('[aria-label="人物信息"]')!.textContent).not.toContain('去找 TA')
    host.querySelector<SVGElement>('[aria-label="查看小林的信息"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    button('去找 TA', host).click()
    await nextTick()
    expect(host.querySelectorAll('.map-location')[1]!.getAttribute('style')).toContain('var(--accent)')
    expect(host.textContent).toContain('回到全景')
    expect(mocks.map).toHaveBeenCalledTimes(1)
    expect(mocks.move).not.toHaveBeenCalled()
    button('确认出发', host).click()
    await flush()
    expect(mocks.move).toHaveBeenCalledOnce()
    expect(mocks.move).toHaveBeenCalledWith('river', { locationId: 'cafe' })
  })
  it('opens the current actor details with keyboard and closes without moving', async () => {
    mocks.map.mockResolvedValue({ map: {
      world: { id: 'river', name: 'river' }, clock: { hhmm: '10:23', label: '10:23' },
      actors: [{ id: 'a', name: '小林', locationId: 'cafe', locationName: '咖啡店', activity: '读书', shiftEndsAt: '20:00', isSelf: false, kind: 'persona' }],
      locations: [{ id: 'cafe', name: '咖啡店', x: 0, y: 0, w: 200, h: 200 }], businesses: [],
    } })
    await mount()
    const marker = host.querySelector<SVGGElement>('[aria-label="查看小林的信息"]')!
    expect(marker.getAttribute('tabindex')).toBe('0')
    marker.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await nextTick()
    const card = host.querySelector('[aria-label="人物信息"]')!
    expect(card.textContent).toContain('咖啡店')
    expect(card.textContent).toContain('读书')
    expect(card.textContent).toContain('20:00')
    expect(card.textContent).not.toContain('空闲')
    button('关闭人物信息', host).click()
    await nextTick()
    expect(host.querySelector('[aria-label="人物信息"]')).toBeNull()
    expect(router.currentRoute.value.path).toBe('/world/river')
  })
})


it('caps crowded map markers and announces the total', async () => {
  mocks.map.mockResolvedValue({ map: {
    world: { id: 'river', name: 'river' }, clock: { hhmm: '10:23' }, businesses: [],
    locations: [{ id: 'place', name: '广场', x: 100, y: 100, w: 100, h: 100, kind: 'public' }],
    actors: Array.from({ length: 12 }, (_, i) => ({ id: `a${i}`, name: `居民${i}`, locationId: 'place', kind: 'npc', isSelf: false })),
  } })
  await mount()
  expect(host.querySelectorAll('.map-dot')).toHaveLength(2)
  expect(host.textContent).toContain('共 12 人')
})
