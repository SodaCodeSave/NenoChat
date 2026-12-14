import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import source from './ui.ts?raw'

const storage = new Map<string, string>()
const root = {
  classList: { toggle: vi.fn() },
  dataset: {} as Record<string, string>,
  style: {
    setProperty: vi.fn(),
    removeProperty: vi.fn(),
  },
}

function installStubs(): void {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
    clear: () => storage.clear(),
  })
  vi.stubGlobal('document', { documentElement: root })
  vi.stubGlobal('window', {
    matchMedia: vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  })
}

async function freshUi() {
  vi.resetModules()
  const mod = await import('./ui')
  setActivePinia(createPinia())
  return mod
}

const serverSettings = {
  theme: 'system',
  accent: 'blue',
  fontScale: 1,
  density: 'cozy',
  sendKey: 'ctrl+enter',
  locale: 'zh-CN',
  reduceMotion: false,
  chatBgUrl: null,
  chatBgAccent: null,
}

beforeEach(() => {
  storage.clear()
  root.dataset = {}
})

describe('发送方式按设备适配', () => {
  it('默认回车发送，非法值也兜底回车', () => {
    expect(source).toContain("const SEND_KEY_KEY = 'nenochat.sendKey'")
    expect(source).toContain("localStorage.getItem(SEND_KEY_KEY) === 'ctrl+enter' ? 'ctrl+enter' : 'enter'")
  })

  it('服务端下发时按设备分流：桌面接受，手机忽略', () => {
    expect(source).toContain('// 手机上没有 Ctrl 键，发送方式只用本机选择，别被服务端的桌面偏好覆盖')
    expect(source).toMatch(/if \(!isMobile\.value\) \{\s*sendKey\.value = settings\.sendKey/)
  })

  it('桌面端接受服务端下发的发送方式', async () => {
    installStubs()
    const { useUiStore } = await freshUi()
    const ui = useUiStore()

    ui.applyServerSettings(serverSettings as never)

    expect(ui.sendKey).toBe('ctrl+enter')
  })

  it('手动切换写入本地偏好，重开 store 仍读回', async () => {
    installStubs()
    const { useUiStore } = await freshUi()
    useUiStore().setSendKey('ctrl+enter')

    const { useUiStore: useUiStoreAgain } = await freshUi()
    expect(useUiStoreAgain().sendKey).toBe('ctrl+enter')
  })
})
