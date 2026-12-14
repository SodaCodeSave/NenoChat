import { describe, expect, it } from 'vitest'
import source from './VoiceSettings.vue?raw'

describe('VoiceSettings', () => {
  it('三家服务商以卡片形式展示，选中即切换', () => {
    expect(source).toContain('VOICE_PROVIDER_CARDS')
    expect(source).toContain('form.provider = card.id')
    expect(source).toContain('MIMO_ONLY')
    expect(source).toContain('VOLCENGINE_ONLY')
    expect(source).toContain('VOICE_OPTIONS')
  })

  it('语音服务可以整体启用，并单独配置识别开关', () => {
    expect(source).toContain('<Switch v-model="form.enabled" size="sm" />')
    expect(source).toContain('<Switch v-model="form.asrEnabled" size="sm" />')
    expect(source).toContain('<Switch v-model="form.voiceTool" size="sm" />')
  })

  it('密钥输入框留空沿用已保存的掩码', () => {
    expect(source).toContain('已保存，留空表示不修改')
    expect(source).toContain('voiceSettingsApi.save(buildPatch())')
    expect(source).toContain('voiceSettingsApi.test()')
  })

  it('火山引擎单独配置 APP ID 与两个集群', () => {
    expect(source).toContain('for-id="voice-app-id"')
    expect(source).toContain('for-id="voice-cluster"')
    expect(source).toContain('for-id="voice-asr-cluster"')
  })
})
