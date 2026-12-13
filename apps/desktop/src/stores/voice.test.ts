import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { VoiceSettings } from '@nenochat/shared'

const { loadMock, saveMock, testMock } = vi.hoisted(() => ({
  loadMock: vi.fn(),
  saveMock: vi.fn(),
  testMock: vi.fn(),
}))

vi.mock('@/api/voice-settings', () => ({
  voiceSettingsApi: { load: loadMock, save: saveMock, test: testMock },
}))

const { useVoiceStore } = await import('@/stores/voice')

function settings(patch: Partial<VoiceSettings> = {}): VoiceSettings {
  return {
    provider: 'mimo',
    enabled: false,
    mode: 'tool',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    appId: null,
    cluster: null,
    asrCluster: null,
    ttsModel: 'mimo-v2.5-tts',
    ttsVoice: 'mimo_default',
    ttsInstruction: null,
    asrModel: 'mimo-v2.5-asr',
    apiKeyMasked: null,
    accessTokenMasked: null,
    voiceProbability: 0,
    voiceTool: false,
    asrEnabled: true,
    asrLanguage: 'auto',
    lastTestOk: null,
    lastTestAt: null,
    lastTestMessage: null,
    ...patch,
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  loadMock.mockReset()
  saveMock.mockReset()
  testMock.mockReset()
})

describe('语音 store', () => {
  it('关闭或未开启识别时麦克风不可用', async () => {
    loadMock.mockResolvedValue({ settings: settings() })
    const store = useVoiceStore()
    await store.load()
    expect(store.asrReady).toBe(false)

    loadMock.mockResolvedValue({ settings: settings({ enabled: true }) })
    await store.load(true)
    expect(store.asrReady).toBe(true)

    loadMock.mockResolvedValue({ settings: settings({ enabled: true, asrEnabled: false }) })
    await store.load(true)
    expect(store.asrReady).toBe(false)
  })

  it('load 默认只请求一次，force 才重新拉取', async () => {
    loadMock.mockResolvedValue({ settings: settings() })
    const store = useVoiceStore()
    await store.load()
    await store.load()
    expect(loadMock).toHaveBeenCalledTimes(1)
    await store.load(true)
    expect(loadMock).toHaveBeenCalledTimes(2)
  })

  it('保存成功后刷新设置，失败时记录错误', async () => {
    saveMock.mockResolvedValueOnce({ settings: settings({ enabled: true }) })
    const store = useVoiceStore()
    expect(await store.save({ enabled: true })).toBe(true)
    expect(store.settings.enabled).toBe(true)

    saveMock.mockRejectedValueOnce(new Error('保存失败'))
    expect(await store.save({ enabled: false })).toBe(false)
    expect(store.error).toBe('保存失败')
  })

  it('测试后更新最近一次测试结果', async () => {
    testMock.mockResolvedValue({
      settings: settings({ lastTestOk: true, lastTestMessage: '合成正常' }),
    })
    const store = useVoiceStore()
    await store.test()
    expect(store.settings.lastTestMessage).toBe('合成正常')
  })

  it('reset 清空缓存', async () => {
    loadMock.mockResolvedValue({ settings: settings({ enabled: true }) })
    const store = useVoiceStore()
    await store.load()
    store.reset()
    expect(store.loaded).toBe(false)
    expect(store.settings.enabled).toBe(false)
  })
})
