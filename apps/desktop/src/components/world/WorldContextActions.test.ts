// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, nextTick, reactive, type App } from 'vue'
import type { WorldMapView } from '@nenochat/shared'
import WorldContextActions from './WorldContextActions.vue'

const mocks = vi.hoisted(() => ({ purchase: vi.fn(), move: vi.fn(), loadTransactions: vi.fn(), push: vi.fn(), refresh: vi.fn(), sessionWorld: vi.fn(), conversations: [] as Array<{id: string; name: string}> }))
vi.mock('@/stores/world', () => ({ useWorldStore: () => mocks }))
vi.mock('@/stores/conversations', () => ({ useConversationsStore: () => ({ refresh: mocks.refresh, get aiConversations() { return mocks.conversations } }) }))
vi.mock('@/api/world', () => ({ worldApi: { sessionWorld: mocks.sessionWorld } }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }) }))
let app: App
let host: HTMLDivElement
const tick = async () => { await Promise.resolve(); await Promise.resolve(); await nextTick() }
function button(label: string) { return [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label) }
function mount() {
  const map = reactive({ world: { id: 'w', currency: '币' }, clock: { hhmm: '10:00' }, locations: [{ id: 'shop', name: '咖啡店', kind: 'business' }, { id: 'home', name: '家', kind: 'home' }], actors: [{ id: 'self', isSelf: true, locationId: 'shop', homeLocationId: 'home' }], wallet: { balance: 30 }, businesses: [{ id: 'b', name: '咖啡店', locationId: 'shop', open: true, openMinute: 540, closeMinute: 1080, products: [{ id: 'p', name: '咖啡', price: 20, stock: 2, onSale: true, soldOut: false }] }] }) as unknown as WorldMapView
  host = document.createElement('div'); document.body.append(host)
  app = createApp(WorldContextActions, { map }); app.mount(host)
  return map
}
beforeEach(() => { vi.resetAllMocks(); mocks.conversations = []; mocks.refresh.mockResolvedValue(undefined) })
afterEach(() => { app?.unmount(); host?.remove() })
it('reviews a shop purchase with price and location before any debit', async () => {
  mount(); button('看菜单')!.click(); await nextTick(); button('购买')!.click(); await nextTick()
  expect(host.textContent).toContain('咖啡店 · 1 件 · 20 币')
  expect(mocks.purchase).not.toHaveBeenCalled(); expect(mocks.move).not.toHaveBeenCalled()
  mocks.purchase.mockResolvedValue({ ok: true }); mocks.loadTransactions.mockResolvedValue(undefined)
  button('确认购买')!.click(); await tick()
  expect(mocks.purchase).toHaveBeenCalledWith('w', expect.objectContaining({ productId: 'p', expectedUnitPrice: 20, requiredLocationId: 'shop' }))
})
it('shows actual unavailable reasons and clears the menu when leaving', async () => {
  const map = mount(); map.businesses[0]!.open = false; button('看菜单')!.click(); await nextTick()
  expect(host.textContent).toContain('未营业（09:00–18:00）'); expect(host.textContent).toContain('店铺未营业')
  map.businesses[0]!.open = true; map.wallet!.balance = 1; await nextTick(); expect(host.textContent).toContain('余额不足')
  map.actors[0]!.locationId = 'home'; await nextTick(); expect(button('家居 / 布置')).toBeTruthy(); expect(button('购买')).toBeUndefined()
  expect(mocks.purchase).not.toHaveBeenCalled(); expect(mocks.move).not.toHaveBeenCalled()
})
it('selects only a bound scene without sending or moving, and reports an empty state', async () => {
  const map = mount(); map.actors.push({ id: 'a', name: '小林', kind: 'ai', isSelf: false, locationId: 'shop', activityKind: 'working', shiftEndsAt: '18:00' } as WorldMapView['actors'][number]); await nextTick()
  expect(host.textContent).toContain('预计 18:00 下班')
  button('选择场景会话')!.click(); await tick(); expect(host.textContent).toContain('没有接入这座城的会话')
  mocks.conversations = [{ id: 'c', name: '小林的场景' }, { id: 'away', name: '远处角色的场景' }]; mocks.sessionWorld.mockImplementation(async (id: string) => ({ world: { id: 'w' }, actorId: id === 'c' ? 'a' : 'elsewhere' }))
  button('选择场景会话')!.click(); await tick(); button('小林的场景')!.click()
  expect(button('远处角色的场景')).toBeUndefined()
  expect(mocks.push).toHaveBeenCalledWith('/c/c'); expect(mocks.purchase).not.toHaveBeenCalled(); expect(mocks.move).not.toHaveBeenCalled()
  map.actors[0]!.locationId = null; await nextTick(); expect(host.textContent).toContain('当前位置未知')
})
