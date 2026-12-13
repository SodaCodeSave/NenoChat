import { z } from 'zod'

/** 语音服务商预设：一套配置同时驱动语音合成与语音识别 */
export const VOICE_PRESETS = [
  {
    id: 'mimo',
    label: '小米 MiMo',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    ttsModel: 'mimo-v2.5-tts',
    ttsVoice: 'mimo_default',
    asrModel: 'mimo-v2.5-asr',
    voiceHint: '支持预置音色名与 mimo_default，留空使用默认音色',
    credentialLabel: 'API Key',
    credentialHint: '在 MiMo 开放平台获取，服务端加密保存',
  },
  {
    id: 'volcengine',
    label: '火山引擎 · 豆包语音',
    baseUrl: 'https://openspeech.bytedance.com',
    ttsModel: 'volcano_tts',
    ttsVoice: 'BV700_streaming',
    asrModel: 'volcano_asr',
    voiceHint: '音色代号，如 BV700_streaming、BV001_streaming；复刻音色填 speaker id',
    credentialLabel: 'Access Token',
    credentialHint: '控制台创建应用后获取的 Access Token，与 APP ID 搭配使用',
  },
  {
    id: 'bailian',
    label: '阿里云百炼 · Qwen',
    baseUrl: 'https://cn-beijing.maas.aliyuncs.com',
    ttsModel: 'qwen-audio-3.1-tts-flash',
    ttsVoice: 'longanhuan_v3.1',
    asrModel: 'qwen3-asr-flash',
    voiceHint: '音色 ID，需与所选模型匹配；自定义音色填音色复刻返回的 id',
    credentialLabel: 'API Key',
    credentialHint: '百炼控制台对应地域的 DASHSCOPE_API_KEY，服务端加密保存',
  },
] as const

export type VoiceProviderId = (typeof VOICE_PRESETS)[number]['id']
export const VOICE_PROVIDER_IDS = VOICE_PRESETS.map((preset) => preset.id) as [
  VoiceProviderId,
  ...VoiceProviderId[],
]

export function findVoicePreset(id: string | null | undefined) {
  return VOICE_PRESETS.find((preset) => preset.id === id) ?? VOICE_PRESETS[0]
}

/** MiMo 预置音色：与官方列表一致，mimo_default 映射为「冰糖」 */
export const MIMO_VOICES = [
  { value: 'mimo_default', label: 'MiMo 默认（冰糖）' },
  { value: '冰糖', label: '冰糖 · 中文女声' },
  { value: '茉莉', label: '茉莉 · 中文女声' },
  { value: '苏打', label: '苏打 · 中文男声' },
  { value: '白桦', label: '白桦 · 中文男声' },
  { value: 'Mia', label: 'Mia · 英文女声' },
  { value: 'Chloe', label: 'Chloe · 英文女声' },
  { value: 'Milo', label: 'Milo · 英文男声' },
  { value: 'Dean', label: 'Dean · 英文男声' },
]

export const VOICE_LANGUAGES = [
  { value: 'auto', label: '自动识别' },
  { value: 'zh', label: '中文' },
  { value: 'en', label: '英文' },
]

/**
 * 语音生成与识别设置。密钥留空表示沿用已保存的密文。
 * 火山引擎的 APP ID 不是密钥，跟随配置明文保存。
 */
export const VoiceSettingsPatchSchema = z.object({
  provider: z.enum(VOICE_PROVIDER_IDS).optional(),
  enabled: z.boolean().optional(),
  mode: z.enum(['tool', 'keyword']).optional(),
  baseUrl: z.string().trim().max(1024).optional(),
  appId: z.string().trim().max(128).nullable().optional(),
  cluster: z.string().trim().max(128).nullable().optional(),
  asrCluster: z.string().trim().max(128).nullable().optional(),
  ttsModel: z.string().trim().max(128).nullable().optional(),
  ttsVoice: z.string().trim().max(128).nullable().optional(),
  ttsInstruction: z.string().trim().max(1000).nullable().optional(),
  asrModel: z.string().trim().max(128).nullable().optional(),
  apiKey: z.string().trim().max(2048).optional(),
  accessToken: z.string().trim().max(2048).optional(),
  voiceProbability: z.number().min(0).max(1).optional(),
  voiceTool: z.boolean().optional(),
  asrEnabled: z.boolean().optional(),
  asrLanguage: z.enum(['auto', 'zh', 'en']).optional(),
})

export type VoiceSettingsPatch = z.infer<typeof VoiceSettingsPatchSchema>

/** 下发给客户端的设置：密钥只回掩码 */
export interface VoiceSettings {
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
  apiKeyMasked: string | null
  accessTokenMasked: string | null
  voiceProbability: number
  voiceTool: boolean
  asrEnabled: boolean
  asrLanguage: 'auto' | 'zh' | 'en'
  lastTestOk: boolean | null
  lastTestAt: number | null
  lastTestMessage: string | null
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  provider: 'mimo',
  enabled: false,
  mode: 'tool',
  baseUrl: '',
  appId: null,
  cluster: null,
  asrCluster: null,
  ttsModel: null,
  ttsVoice: null,
  ttsInstruction: null,
  asrModel: null,
  apiKeyMasked: null,
  accessTokenMasked: null,
  voiceProbability: 0,
  voiceTool: false,
  asrEnabled: true,
  asrLanguage: 'auto',
  lastTestOk: null,
  lastTestAt: null,
  lastTestMessage: null,
}
