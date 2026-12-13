import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import {
  DEFAULT_VOICE_SETTINGS,
  type VoiceSettings,
  type VoiceSettingsPatch,
} from '@nenochat/shared'
import { voiceSettingsApi } from '@/api/voice-settings'

/**
 * 语音设置缓存：聊天页靠它判断合成与识别是否可用，
 * 设置页保存/测试后刷新同一份数据。
 */
export const useVoiceStore = defineStore('voice', () => {
  const settings = ref<VoiceSettings>({ ...DEFAULT_VOICE_SETTINGS })
  const loaded = ref(false)
  const loading = ref(false)
  const error = ref<string | null>(null)

  const asrReady = computed(() => settings.value.enabled && settings.value.asrEnabled)
  const ttsReady = computed(() => settings.value.enabled)

  async function load(force = false): Promise<void> {
    if (loading.value) return
    if (loaded.value && !force) return
    loading.value = true
    error.value = null
    try {
      settings.value = (await voiceSettingsApi.load()).settings
      loaded.value = true
    } catch (e) {
      error.value = e instanceof Error ? e.message : '读取语音设置失败'
    } finally {
      loading.value = false
    }
  }

  async function save(patch: VoiceSettingsPatch): Promise<boolean> {
    loading.value = true
    error.value = null
    try {
      settings.value = (await voiceSettingsApi.save(patch)).settings
      loaded.value = true
      return true
    } catch (e) {
      error.value = e instanceof Error ? e.message : '保存语音设置失败'
      return false
    } finally {
      loading.value = false
    }
  }

  async function test(): Promise<void> {
    error.value = null
    try {
      settings.value = (await voiceSettingsApi.test()).settings
    } catch (e) {
      error.value = e instanceof Error ? e.message : '测试语音服务失败'
    }
  }

  /** 登出或切换账号时清空，下次进页面重新拉 */
  function reset(): void {
    settings.value = { ...DEFAULT_VOICE_SETTINGS }
    loaded.value = false
    error.value = null
  }

  return { settings, loaded, loading, error, asrReady, ttsReady, load, save, test, reset }
})
