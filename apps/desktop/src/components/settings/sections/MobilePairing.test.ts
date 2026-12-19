/* @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'

const mocks = vi.hoisted(() => ({
  code: vi.fn(), info: vi.fn(), toggle: vi.fn(), qr: vi.fn(),
}))
vi.mock('@/api/endpoints', () => ({ pairingApi: { code: mocks.code } }))
vi.mock('@/platform/local-server', () => ({ localServerInfo: mocks.info, setLanAccess: mocks.toggle }))
vi.mock('qrcode', () => ({ default: { toString: mocks.qr } }))
vi.mock('@/components/ui/form/SettingsCard.vue', () => ({ default: { template: '<div><slot /></div>' } }))
vi.mock('@/components/ui/form/SettingRow.vue', () => ({ default: { template: '<div><slot /></div>' } }))
vi.mock('@/components/ui/form/Switch.vue', () => ({ default: {
  props: ['modelValue', 'disabled'], emits: ['update:modelValue'],
  template: '<button :disabled="disabled" @click="$emit(\'update:modelValue\', !modelValue)">切换</button>',
} }))
vi.mock('@/components/ui/form/Button.vue', () => ({ default: {
  props: ['disabled'], template: '<button :disabled="disabled"><slot /></button>',
} }))
vi.mock('@/components/ui/SvgIcon.vue', () => ({ default: { template: '<span>二维码</span>' } }))
vi.mock('@/components/ui/ErrorText.vue', () => ({ default: { props: ['error'], template: '<span>{{ String(error) }}</span>' } }))

import MobilePairing from './MobilePairing.vue'

const flush = async () => { for (let i = 0; i < 8; i++) { await Promise.resolve(); await nextTick() } }
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('手机接入', () => {
  let host: HTMLDivElement
  let app: ReturnType<typeof createApp>
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.info.mockResolvedValue({ lanEnabled: true, lanUrl: 'http://192.0.2.1:3000' })
    mocks.toggle.mockImplementation(async (enabled: boolean) => ({ lanEnabled: enabled, lanUrl: enabled ? 'http://192.0.2.1:3000' : null }))
    mocks.qr.mockResolvedValue('<svg/>')
    host = document.createElement('div')
    document.body.append(host)
    app = createApp(MobilePairing)
  })
  afterEach(() => { app.unmount(); host.remove() })

  it('首次申请失败后，二维码为空仍能重试', async () => {
    mocks.code.mockRejectedValueOnce(new Error('暂时不可用')).mockResolvedValueOnce({ code: '123456', expiresAt: Date.now() + 60000 })
    app.mount(host)
    await flush()
    expect(host.textContent).toContain('暂时不可用')
    const retry = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('重试生成配对码'))!
    retry.click()
    await flush()
    expect(mocks.code).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain('123456')
  })

  it('关闭并重新开启后，旧的异步结果不能覆盖新配对码', async () => {
    const old = deferred<{ code: string; expiresAt: number }>()
    mocks.code.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ code: '222222', expiresAt: Date.now() + 60000 })
    app.mount(host)
    await flush()
    const toggle = host.querySelector('button')!
    toggle.click()
    await flush()
    toggle.click()
    await flush()
    old.resolve({ code: '111111', expiresAt: Date.now() + 60000 })
    await flush()
    expect(host.textContent).toContain('222222')
    expect(host.textContent).not.toContain('111111')
  })
})
