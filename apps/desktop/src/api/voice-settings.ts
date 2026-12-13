import {
  API_PREFIX,
  VOICE_LANGUAGES,
  VOICE_PRESETS,
  findVoicePreset,
  type VoiceProviderId,
  type VoiceSettings,
  type VoiceSettingsPatch,
} from '@nenochat/shared'
import { http } from './http'

const p = (path: string): string => `${API_PREFIX}${path}`

export const voiceSettingsApi = {
  load: () => http.get<{ settings: VoiceSettings }>(p('/voice-settings')),
  save: (body: VoiceSettingsPatch) =>
    http.patch<{ settings: VoiceSettings }>(p('/voice-settings'), body),
  test: () => http.post<{ settings: VoiceSettings }>(p('/voice-settings/test')),
}

export { VOICE_LANGUAGES, VOICE_PRESETS, findVoicePreset }
export type { VoiceProviderId, VoiceSettings, VoiceSettingsPatch }
