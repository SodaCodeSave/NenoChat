import {
  DEFAULT_IMAGE_GENERATION_SETTINGS,
  findImagePreset,
  type ImageGenerationSettings,
} from '@nenochat/shared'
import { one, type Executor } from '../index'
import { now } from '../../util/clock'

export interface ImageSettingsRow {
  user_id: string
  preset: string
  provider_id: string | null
  base_url: string
  api_key_enc: string | null
  model: string
  size: string
  quality: string
  enabled: number
  appearance_enabled: number
  appearance_default: string
  trigger_mode: string
  keywords: string
  keyword_always: number
  reveal_animation: number
  last_test_ok: number | null
  last_test_at: number | null
  last_test_message: string | null
  updated_at: number
}

export async function readImageSettings(
  db: Executor,
  userId: string,
): Promise<ImageSettingsRow | undefined> {
  return one<ImageSettingsRow>(db, 'SELECT * FROM ai_image_settings WHERE user_id = ?', [userId])
}

export interface WriteImageSettingsInput {
  userId: string
  preset: string
  providerId: string | null
  baseUrl: string
  apiKeyEnc: string | null
  model: string
  size: string
  quality: string
  enabled: boolean
  appearanceEnabled: boolean
  appearanceDefault: 'include' | 'exclude'
  triggerMode: 'tool' | 'keyword'
  keywords: string[]
  keywordAlways: boolean
  revealAnimation: boolean
}

/** 没有就用默认值建档，再整体覆盖写回；用户只有一套图像设置 */
export async function writeImageSettings(
  db: Executor,
  input: WriteImageSettingsInput,
): Promise<ImageSettingsRow> {
  await one(
    db,
    `INSERT INTO ai_image_settings (user_id, updated_at)
     VALUES (?, ?)
     ON CONFLICT (user_id) DO NOTHING`,
    [input.userId, now()],
  )
  const row = await one<ImageSettingsRow>(
    db,
    `UPDATE ai_image_settings
     SET preset = ?, provider_id = ?, base_url = ?, api_key_enc = ?, model = ?, size = ?, quality = ?,
         enabled = ?, appearance_enabled = ?, appearance_default = ?, trigger_mode = ?, keywords = ?,
         keyword_always = ?, reveal_animation = ?, updated_at = ?
     WHERE user_id = ?
     RETURNING *`,
    [
      input.preset,
      input.providerId,
      input.baseUrl,
      input.apiKeyEnc,
      input.model,
      input.size,
      input.quality,
      input.enabled ? 1 : 0,
      input.appearanceEnabled ? 1 : 0,
      input.appearanceDefault,
      input.triggerMode,
      JSON.stringify(input.keywords),
      input.keywordAlways ? 1 : 0,
      input.revealAnimation ? 1 : 0,
      now(),
      input.userId,
    ],
  )
  if (!row) throw new Error('写入图像生成设置失败')
  return row
}

/** 记录一次连通性测试的结果 */
export async function recordImageTest(
  db: Executor,
  userId: string,
  ok: boolean,
  message: string,
): Promise<void> {
  await one(
    db,
    `UPDATE ai_image_settings
     SET last_test_ok = ?, last_test_at = ?, last_test_message = ?
     WHERE user_id = ?`,
    [ok ? 1 : 0, now(), message.slice(0, 512), userId],
  )
}

export function parseKeywords(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
  } catch {
    return []
  }
}

export function mapImageSettings(
  row: ImageSettingsRow | undefined,
  maskApiKey: (enc: string | null) => string | null,
): ImageGenerationSettings {
  if (!row) return { ...DEFAULT_IMAGE_GENERATION_SETTINGS }
  return {
    enabled: row.enabled !== 0,
    mode: row.provider_id ? 'provider' : 'custom',
    preset: findImagePreset(row.preset).id,
    providerId: row.provider_id,
    baseUrl: row.base_url,
    apiKeyMasked: maskApiKey(row.api_key_enc),
    model: row.model,
    size: row.size || '1024x1024',
    quality: (row.quality as ImageGenerationSettings['quality']) || 'medium',
    appearanceEnabled: row.appearance_enabled !== 0,
    appearanceDefault: row.appearance_default === 'include' ? 'include' : 'exclude',
    triggerMode: row.trigger_mode === 'keyword' ? 'keyword' : 'tool',
    keywords: parseKeywords(row.keywords),
    keywordAlways: row.keyword_always !== 0,
    revealAnimation: row.reveal_animation !== 0,
    lastTestOk: row.last_test_ok === null ? null : row.last_test_ok !== 0,
    lastTestAt: row.last_test_at,
    lastTestMessage: row.last_test_message,
  }
}
