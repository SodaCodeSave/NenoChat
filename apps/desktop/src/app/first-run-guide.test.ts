// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { dismissFirstRun, firstRunGuidePath, firstRunKey } from './first-run-guide'

const base = { serverId: 's1', userId: 'u1', aiEnabled: true, readManagedMode: async () => false, isCurrent: () => true }
beforeEach(() => localStorage.clear())

describe('首次登录后的独立引导', () => {
  it('没有默认模型时进入独立页面，已配置时不打断', async () => {
    const readSettings = vi.fn().mockResolvedValueOnce({ defaultModel: null, defaultModelProviderId: null })
      .mockResolvedValueOnce({ defaultModel: 'model', defaultModelProviderId: 'provider' })
    expect(await firstRunGuidePath({ ...base, readSettings })).toBe('/onboarding')
    expect(await firstRunGuidePath({ ...base, readSettings })).toBeNull()
  })

  it('跳过仅影响当前服务器和账号；AI 关闭时不读取设置', async () => {
    const readSettings = vi.fn(async () => ({ defaultModel: null, defaultModelProviderId: null }))
    dismissFirstRun(firstRunKey('s1', 'u1'))
    expect(await firstRunGuidePath({ ...base, readSettings })).toBeNull()
    expect(await firstRunGuidePath({ ...base, aiEnabled: false, readSettings })).toBeNull()
    expect(readSettings).not.toHaveBeenCalled()
    expect(await firstRunGuidePath({ ...base, userId: 'u2', readSettings })).toBe('/onboarding')
  })

  it('服务器代管模型时不要求用户配置自己的 API Key', async () => {
    const readSettings = async () => ({ defaultModel: null, defaultModelProviderId: null })
    expect(await firstRunGuidePath({ ...base, readSettings, readManagedMode: async () => true })).toBeNull()
  })

  it('设置接口不可用或等待时切换账号，保持正常落点', async () => {
    const readSettings = vi.fn().mockRejectedValueOnce(new Error('offline'))
    expect(await firstRunGuidePath({ ...base, readSettings })).toBeNull()
    let current = true
    readSettings.mockImplementationOnce(async () => {
      current = false
      return { defaultModel: null, defaultModelProviderId: null }
    })
    expect(await firstRunGuidePath({ ...base, readSettings, isCurrent: () => current })).toBeNull()
  })
})
