// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({ fetch: vi.fn(), install: vi.fn() }))
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: vi.fn() }))
vi.mock('@/platform/device', () => ({ platformName: () => 'windows' }))
vi.mock('@/platform/update/bridge', () => ({
  UpdateCancelled: class extends Error {}, updateHost: () => 'desktop',
  desktopFetchText: mock.fetch, desktopInstall: mock.install, desktopProbe: async () => 1,
  appVariant: async () => 'regular', androidCanInstall: vi.fn(), androidCancelDownload: vi.fn(),
  androidDownload: vi.fn(), androidFetchText: vi.fn(), androidInstall: vi.fn(),
  androidOpenInstallSettings: vi.fn(), androidProbe: vi.fn(),
}))
vi.mock('@/platform/update/releases', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/platform/update/releases')>()
  return { ...actual, parseRelease: () => ({ version: '999.0.0', notes: '' }),
    planUpdate: () => ({ kind: 'desktop', installer: { size: 1 }, signature: { url: 'https://example.invalid/sig' } }),
    buildKernelPayload: () => ({}) }
})

import { checkForUpdates, installUpdate, retryUpdate, updaterState } from './use-updater'

beforeEach(() => {
  vi.resetAllMocks()
  updaterState().dialogOpen = false
})

describe('更新重试', () => {
  it('手动检查失败显示错误，重试重新检查', async () => {
    mock.fetch.mockRejectedValue(new Error('offline'))
    await checkForUpdates(false)
    expect(updaterState()).toMatchObject({ status: 'error', errorPhase: 'check', dialogOpen: true, version: '' })
    mock.fetch.mockResolvedValue('{}')
    retryUpdate()
    await vi.waitFor(() => expect(updaterState().status).toBe('available'))
    expect(mock.install).not.toHaveBeenCalled()
  })

  it('安装失败后重试安装，不重新检查版本', async () => {
    mock.fetch.mockResolvedValue('{}')
    await checkForUpdates(false)
    mock.install.mockRejectedValueOnce(new Error('install failed')).mockResolvedValueOnce(undefined)
    await installUpdate()
    expect(updaterState()).toMatchObject({ status: 'error', errorPhase: 'install' })
    const fetchCount = mock.fetch.mock.calls.length
    retryUpdate()
    await vi.waitFor(() => expect(mock.install).toHaveBeenCalledTimes(2))
    expect(mock.fetch).toHaveBeenCalledTimes(fetchCount + 1)
  })
})
