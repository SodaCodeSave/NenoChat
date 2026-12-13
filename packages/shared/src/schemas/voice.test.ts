import { describe, expect, it } from 'vitest'
import {
  VOICE_PRESETS,
  VOICE_PROVIDER_IDS,
  VoiceSettingsPatchSchema,
  findVoicePreset,
} from './voice'

describe('语音服务商预设', () => {
  it('三家服务商都提供合成与识别的默认模型', () => {
    expect(VOICE_PROVIDER_IDS).toEqual(['mimo', 'volcengine', 'bailian'])
    for (const preset of VOICE_PRESETS) {
      expect(preset.baseUrl).toMatch(/^https:\/\//)
      expect(preset.ttsModel.length).toBeGreaterThan(0)
      expect(preset.asrModel.length).toBeGreaterThan(0)
      expect(preset.ttsVoice.length).toBeGreaterThan(0)
    }
  })

  it('未知服务商回退到 MiMo', () => {
    expect(findVoicePreset('unknown').id).toBe('mimo')
  })

  it('设置补丁只接受合法的服务商与语种', () => {
    expect(VoiceSettingsPatchSchema.safeParse({ provider: 'volcengine' }).success).toBe(true)
    expect(VoiceSettingsPatchSchema.safeParse({ provider: 'unknown' }).success).toBe(false)
    expect(VoiceSettingsPatchSchema.safeParse({ asrLanguage: 'zh' }).success).toBe(true)
    expect(VoiceSettingsPatchSchema.safeParse({ asrLanguage: 'fr' }).success).toBe(false)
  })
})
