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
})
