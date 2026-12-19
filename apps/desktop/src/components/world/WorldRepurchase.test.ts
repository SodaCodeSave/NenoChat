// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import type { WorldBusinessView } from '@nenochat/shared'
import WorldRepurchase from './WorldRepurchase.vue'

const world = vi.hoisted(() => ({ purchase: vi.fn(), loadTransactions: vi.fn() }))
vi.mock('@/stores/world', () => ({ useWorldStore: () => world }))
let app: App
let host: HTMLDivElement
const store: WorldBusinessView = {
  id: 'coffee-shop', key: 'coffee-shop', name: '咖啡店', kind: 'cafe', description: '',
  locationId: 'cafe', openMinute: 0, closeMinute: 1439, open: true, lastPurchaseProductId: 'latte',
  products: [{ id: 'latte', key: 'latte', name: '拿铁', kind: 'drink', price: 22, stock: 8, onSale: true, soldOut: false }],
}
function mount(business = store, locationId = 'cafe') {
  host = document.createElement('div')
  app = createApp(WorldRepurchase, { worldId: 'town', business, currency: '币', locationId, balance: 100 })
  app.mount(host)
}
function button(label: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll('button')].find((el) => el.textContent?.trim() === label)
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await nextTick() }
beforeEach(() => { vi.resetAllMocks(); world.loadTransactions.mockResolvedValue(undefined) })
afterEach(() => app?.unmount())

describe('WorldRepurchase', () => {
  it('opens a review without purchasing and uses the same nonce on a failed transport retry', async () => {
    world.purchase.mockResolvedValueOnce(null).mockResolvedValueOnce({ ok: true })
    mount()
    button('再买一次')!.click()
    await nextTick()
    expect(host.textContent).toContain('22')
    expect(world.purchase).not.toHaveBeenCalled()
    button('确认购买')!.click()
    await flush()
    expect(world.purchase).toHaveBeenCalledOnce()
    expect(world.purchase).toHaveBeenCalledWith('town', expect.objectContaining({ productId: 'latte', expectedUnitPrice: 22, requiredLocationId: 'cafe' }))
    expect(host.textContent).toContain('不会重复扣款')
    button('确认购买')!.click()
    await flush()
    expect(world.purchase).toHaveBeenCalledTimes(2)
    expect(world.purchase.mock.calls[1]).toEqual(world.purchase.mock.calls[0])
  })
  it('shows the server rejection and requires a new review after a stale quote', async () => {
    world.purchase.mockResolvedValueOnce({ ok: false, reason: 'price_changed', detail: '商品价格已变化，请刷新后重新确认' })
    mount()
    button('再买一次')!.click()
    await nextTick()
    button('确认购买')!.click()
    await flush()
    expect(host.textContent).toContain('商品价格已变化')
    expect(button('确认购买')).toBeUndefined()
    expect(world.loadTransactions).not.toHaveBeenCalled()
  })
  it('shows a stale location rejection without reporting a purchase', async () => {
    world.purchase.mockResolvedValueOnce({ ok: false, reason: 'not_found', detail: '你已经离开这家店' })
    mount()
    button('再买一次')!.click()
    await nextTick()
    button('确认购买')!.click()
    await flush()
    expect(host.textContent).toContain('你已经离开这家店')
    expect(world.loadTransactions).not.toHaveBeenCalled()
  })
  it('does not offer review from another location', () => {
    mount(store, 'home')
    expect(button('再买一次')).toBeUndefined()
    expect(host.textContent).toContain('到店后')
  })
  it('does not offer review for sold-out products', () => {
    mount({ ...store, products: [{ ...store.products[0]!, soldOut: true, stock: 0 }] })
    expect(button('再买一次')).toBeUndefined()
    expect(host.textContent).toContain('暂时售罄')
  })
})

