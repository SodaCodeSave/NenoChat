import {
  DEFAULT_VOICE_SETTINGS,
  findVoicePreset,
  type VoiceProviderId,
  type VoiceSettings,
} from '@nenochat/shared'
import { one, type Executor } from '../index'
import { now } from '../../util/clock'

export interface VoiceSettingsRow {
  user_id: string
  provider: string
  enabled: number
  mode: string
  base_url: string
  app_id: string | null
  cluster: string | null
  asr_cluster: string | null
  tts_model: string | null
  tts_voice: string | null
  tts_instruction: string | null
  asr_model: string | null
  secret_enc: string | null
  voice_probability: number
  voice_tool: number
  asr_enabled: number
  asr_language: string
  last_test_ok: number | null
  last_test_at: number | null
  last_test_message: string | null
  updated_at: number
}

export async function readVoiceSettings(
  db: Executor,
  userId: string,
): Promise<VoiceSettingsRow | undefined> {
  return one<VoiceSettingsRow>(db, 'SELECT * FROM voice_settings WHERE user_id = ?', [userId])
}

/** 掩码交给调用方注入，repo 不碰加解密 */
export function mapVoiceSettings(
  row: VoiceSettingsRow | undefined,
  mask: (enc: string | null) => { apiKey: string | null; accessToken: string | null },
): VoiceSettings {
  if (!row) return { ...DEFAULT_VOICE_SETTINGS }
  const preset = findVoicePreset(row.provider)
  const masked = mask(row.secret_enc)
  return {
    provider: preset.id as VoiceProviderId,
    enabled: row.enabled === 1,
    mode: row.mode === 'keyword' ? 'keyword' : 'tool',
    baseUrl: row.base_url || preset.baseUrl,
    appId: row.app_id,
    cluster: row.cluster,
    asrCluster: row.asr_cluster,
    ttsModel: row.tts_model || preset.ttsModel,
    ttsVoice: row.tts_voice || preset.ttsVoice,
    ttsInstruction: row.tts_instruction,
    asrModel: row.asr_model || preset.asrModel,
    apiKeyMasked: masked.apiKey,
    accessTokenMasked: masked.accessToken,
    voiceProbability: row.voice_probability,
    voiceTool: row.voice_tool === 1,
    asrEnabled: row.asr_enabled === 1,
    asrLanguage: row.asr_language === 'zh' || row.asr_language === 'en' ? row.asr_language : 'auto',
    lastTestOk: row.last_test_ok === null ? null : row.last_test_ok === 1,
    lastTestAt: row.last_test_at,
    lastTestMessage: row.last_test_message,
  }
}

export interface WriteVoiceSettingsInput {
  userId: string
  provider: VoiceProviderId
  enabled: boolean
  mode: 'tool' | 'keyword'
  baseUrl: string
  appId: string | null
  cluster: string | null
  asrCluster: string | null
  ttsModel: string | null
  ttsVoice: string | null
  ttsInstruction: string | null
  asrModel: string | null
  secretEnc: string | null
  voiceProbability: number
  voiceTool: boolean
  asrEnabled: boolean
  asrLanguage: 'auto' | 'zh' | 'en'
}

/** 单用户单套设置：不存在则建档，再整体覆盖写回 */
export async function writeVoiceSettings(
  db: Executor,
  input: WriteVoiceSettingsInput,
): Promise<VoiceSettingsRow> {
  await one(
    db,
    `INSERT INTO voice_settings (user_id, updated_at) VALUES (?, ?)
     ON CONFLICT (user_id) DO NOTHING`,
    [input.userId, now()],
  )
  const row = await one<VoiceSettingsRow>(
    db,
    `UPDATE voice_settings SET
       provider = ?, enabled = ?, mode = ?, base_url = ?, app_id = ?, cluster = ?, asr_cluster = ?,
       tts_model = ?, tts_voice = ?, tts_instruction = ?, asr_model = ?, secret_enc = ?,
       voice_probability = ?, voice_tool = ?, asr_enabled = ?, asr_language = ?, updated_at = ?
     WHERE user_id = ? RETURNING *`,
    [
      input.provider,
      input.enabled ? 1 : 0,
      input.mode,
      input.baseUrl,
      input.appId,
      input.cluster,
      input.asrCluster,
      input.ttsModel,
      input.ttsVoice,
      input.ttsInstruction,
      input.asrModel,
      input.secretEnc,
      input.voiceProbability,
      input.voiceTool ? 1 : 0,
      input.asrEnabled ? 1 : 0,
      input.asrLanguage,
      now(),
      input.userId,
    ],
  )
  if (!row) throw new Error('写入语音设置失败')
  return row
}

export async function recordVoiceTest(
  db: Executor,
  userId: string,
  ok: boolean,
  message: string,
): Promise<void> {
  await one(
    db,
    'UPDATE voice_settings SET last_test_ok = ?, last_test_at = ?, last_test_message = ? WHERE user_id = ?',
    [ok ? 1 : 0, now(), message.slice(0, 200), userId],
  )
}
