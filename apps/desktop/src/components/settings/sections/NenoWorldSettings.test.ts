// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

const update = vi.fn(async (_patch: unknown) => ({ settings: {} }))

vi.mock('@/api/endpoints', () => ({
  settingsApi: { update: (patch: unknown) => update(patch) },
}))

const { default: NenoWorldSettings } = await import('@/components/settings/sections/NenoWorldSettings.vue')
const { useUiStore } = await import('@/stores/ui')

let app: App | null = null
const host = document.createElement('div')
document.body.appendChild(host)

beforeEach(() => {
  localStorage.clear()
  update.mockClear()
})

afterEach(() => {
  app?.unmount()
  app = null
  host.innerHTML = ''
})

function mount(): void {
  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp({ render: () => h(NenoWorldSettings) })
  app.use(pinia)
  app.mount(host)
}

describe('设置页的 NenoWorld 开关', () => {
  it('默认开着，标题带 Beta', async () => {
    mount()
    await nextTick()
    const ui = useUiStore()
    expect(ui.nenoWorldEnabled).toBe(true)
    expect(host.textContent).toContain('NenoWorld')
    expect(host.textContent).toContain('Beta')
    expect(host.textContent).toContain('启用 NenoWorld')
  })

  it('关掉后立刻生效，并把状态写回服务端', async () => {
    mount()
    await nextTick()
    const ui = useUiStore()

    const toggle = host.querySelector('#neno-world-toggle') as HTMLElement
    expect(toggle).toBeTruthy()
    toggle.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(ui.nenoWorldEnabled).toBe(false)
    expect(localStorage.getItem('nenochat.nenoWorldEnabled')).toBe('false')
    expect(update).toHaveBeenCalledWith({ nenoWorldEnabled: false })
  })

  it('可以把引导标记清掉，下次进页面再弹一次', async () => {
    mount()
    await nextTick()
    const ui = useUiStore()
    ui.markNenoWorldIntroSeen()
    expect(ui.nenoWorldIntroSeen).toBe(true)

    const button = [...host.querySelectorAll('button')].find((row) =>
      row.textContent?.includes('下次进入时再弹一次'),
    )!
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()

    expect(ui.nenoWorldIntroSeen).toBe(false)
  })

  it('行为开关默认全开，每个都能单独切', async () => {
    mount()
    await nextTick()
    const ui = useUiStore()

    for (const key of ['routines', 'needs', 'fullShiftWage', 'gossip', 'npcCustomers', 'eventCleanup']) {
      const el = host.querySelector(`#world-${key}-toggle`) as HTMLElement
      expect(el, `${key} 开关没渲染`).toBeTruthy()
      expect(el.getAttribute('data-state')).toBe('checked')
    }
    expect(host.textContent).toContain('让居民自己过日子')
    expect(host.textContent).toContain('居民会互相传话')
    expect(host.textContent).toContain('居民会饿也会困')

    const gossip = host.querySelector('#world-gossip-toggle') as HTMLElement
    gossip.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(ui.worldBehavior.gossip).toBe(false)
    // 只动这一项，别的开关不受影响
    expect(ui.worldBehavior.routines).toBe(true)
    expect(JSON.parse(localStorage.getItem('nenochat.worldBehavior')!).gossip).toBe(false)
    expect(update).toHaveBeenCalledWith({ worldGossip: false })
  })

  it('总开关关掉后，行为开关全部禁用但值不变', async () => {
    mount()
    await nextTick()
    const ui = useUiStore()

    ui.setNenoWorldEnabled(false)
    await nextTick()

    const routines = host.querySelector('#world-routines-toggle') as HTMLElement
    expect(routines.hasAttribute('disabled')).toBe(true)
    expect(routines.getAttribute('data-state')).toBe('checked')
  })
})
