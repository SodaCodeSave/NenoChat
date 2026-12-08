import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const storage = new Map<string, string>()
const root = {
  classList: { toggle: vi.fn() },
  dataset: {} as Record<string, string>,
  style: {
    setProperty: vi.fn(),
    removeProperty: vi.fn(),
  },
}
const mediaQueryList = {
  matches: false,
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  addListener: vi.fn(),
  removeListener: vi.fn(),
}

function installStubs(): void {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
    clear: () => storage.clear(),
  })
  vi.stubGlobal('document', { documentElement: root })
  vi.stubGlobal('window', { matchMedia: vi.fn(() => mediaQueryList) })
}

async function freshUi() {
  vi.resetModules()
  const mod = await import('./ui')
  setActivePinia(createPinia())
  return mod
}

beforeEach(() => {
  storage.clear()
  root.dataset = {}
  installStubs()
})

describe('导航按钮可见性', () => {
  it('默认三个一级导航全部显示', async () => {
    const { useUiStore } = await freshUi()
    const ui = useUiStore()

    expect(ui.visibleNav).toEqual(['messages', 'contacts', 'moments'])
    expect(ui.isNavVisible('contacts')).toBe(true)
    expect(ui.isNavVisible('moments')).toBe(true)
  })

  it('关闭通讯录只影响该项，偏好写入 localStorage', async () => {
    const { useUiStore } = await freshUi()
    const ui = useUiStore()

    ui.setNavVisible('contacts', false)

    expect(ui.visibleNav).toEqual(['messages', 'moments'])
    expect(ui.isNavVisible('contacts')).toBe(false)
    expect(storage.get('nenochat.visibleNav')).toBe('["messages","moments"]')
  })

  it('重开 store 读回偏好，通讯录和动态可全部关掉', async () => {
    storage.set('nenochat.visibleNav', '["messages"]')
    const { useUiStore } = await freshUi()
    const ui = useUiStore()

    expect(ui.visibleNav).toEqual(['messages'])
    expect(ui.isNavVisible('contacts')).toBe(false)
    expect(ui.isNavVisible('moments')).toBe(false)
  })

  it('脏数据补回主页并剔除非法项', async () => {
    storage.set('nenochat.visibleNav', '["contacts","bogus"]')
    const { useUiStore } = await freshUi()
    const ui = useUiStore()

    expect(ui.visibleNav).toEqual(['messages', 'contacts'])
  })

  it('主页无法被隐藏', async () => {
    const { useUiStore } = await freshUi()
    const ui = useUiStore()

    ui.setNavVisible('messages' as 'contacts', false)

    expect(ui.visibleNav).toContain('messages')
  })
})
