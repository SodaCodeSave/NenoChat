import {
  decryptSecret,
  encryptSecret,
  maskSecret,
} from '../util/crypto'
import { err } from '../util/errors'
import {
  ConnectorRequestError,
  fetchConnectorJson,
} from '../connectors/http'
import {
  findVoicePreset,
  type ChatToolDef,
  type VoiceProviderId,
  type VoiceSettings,
  type VoiceSettingsPatch,
} from '@nenochat/shared'
import type { DB } from '../db'
import * as repo from '../db/repo/voice'
import * as connectorRepo from '../db/repo/connectors'
import { takeRateLimit, wavDurationSeconds } from './connector-service'

export { takeRateLimit, wavDurationSeconds }

/** 语音服务的运行态：设置 + 解密后的凭据，不直接下发客户端 */
export interface VoiceRuntime {
  provider: VoiceProviderId
  enabled: boolean
  mode: 'tool' | 'keyword'
  baseUrl: string
  appId: string
  cluster: string
  asrCluster: string
  ttsModel: string
  ttsVoice: string
  ttsInstruction: string
  asrModel: string
  apiKey: string
  accessToken: string
  voiceProbability: number
  voiceTool: boolean
  asrEnabled: boolean
  asrLanguage: 'auto' | 'zh' | 'en'
}

export interface VoiceAudio {
  bytes: Buffer
  mime: string
}

/** 密钥随设置一起加密成一个 JSON 字段，解密失败按空处理 */
function readSecrets(enc: string | null): Record<string, string> {
  if (!enc) return {}
  try {
    const parsed = JSON.parse(decryptSecret(enc)) as Record<string, unknown>
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string') out[key] = value
    }
    return out
  } catch {
    return {}
  }
}

function encodeSecrets(secret: Record<string, string>): string | null {
  const cleaned: Record<string, string> = {}
  for (const [key, value] of Object.entries(secret)) {
    if (typeof value === 'string' && value.trim()) cleaned[key] = value.trim()
  }
  return Object.keys(cleaned).length > 0 ? encryptSecret(JSON.stringify(cleaned)) : null
}

function mapRuntime(row: repo.VoiceSettingsRow): VoiceRuntime {
  const preset = findVoicePreset(row.provider)
  const secret = readSecrets(row.secret_enc)
  return {
    provider: preset.id,
    enabled: row.enabled === 1,
    mode: row.mode === 'keyword' ? 'keyword' : 'tool',
    baseUrl: (row.base_url || preset.baseUrl).trim().replace(/\/+$/, ''),
    appId: row.app_id?.trim() || '',
    cluster: row.cluster?.trim() || preset.ttsModel,
    asrCluster: row.asr_cluster?.trim() || '',
    ttsModel: row.tts_model?.trim() || preset.ttsModel,
    ttsVoice: row.tts_voice?.trim() || preset.ttsVoice,
    ttsInstruction: row.tts_instruction?.trim() || '',
    asrModel: row.asr_model?.trim() || preset.asrModel,
    apiKey: secret.apiKey ?? '',
    accessToken: secret.accessToken ?? '',
    voiceProbability: row.voice_probability,
    voiceTool: row.voice_tool === 1,
    asrEnabled: row.asr_enabled === 1,
    asrLanguage: row.asr_language === 'zh' || row.asr_language === 'en' ? row.asr_language : 'auto',
  }
}

/** 老数据兜底：还没建语音设置行时，沿用原来启用的 MiMo 连接器 */
async function legacyRuntime(db: DB, ownerId: string): Promise<VoiceRuntime | null> {
  const rows = await connectorRepo.listEnabledByType(db, ownerId, 'mimo')
  const row = rows[0]
  if (!row) return null
  let config: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(row.config || '{}') as unknown
    if (parsed && typeof parsed === 'object') config = parsed as Record<string, unknown>
  } catch {
    /* 坏配置按空处理 */
  }
  const enc = row.secret_enc ? readSecrets(row.secret_enc) : {}
  const preset = findVoicePreset('mimo')
  const str = (value: unknown, fallback = ''): string =>
    typeof value === 'string' && value.trim() ? value.trim() : fallback
  return {
    provider: 'mimo',
    enabled: true,
    mode: config.mode === 'keyword' ? 'keyword' : 'tool',
    baseUrl: str(config.baseUrl, preset.baseUrl).replace(/\/+$/, ''),
    appId: '',
    cluster: preset.ttsModel,
    asrCluster: '',
    ttsModel: preset.ttsModel,
    ttsVoice: str(config.ttsVoice, preset.ttsVoice),
    ttsInstruction: str(config.ttsInstruction),
    asrModel: preset.asrModel,
    apiKey: enc.apiKey ?? '',
    accessToken: '',
    voiceProbability:
      typeof config.voiceProbability === 'number' ? Math.min(1, Math.max(0, config.voiceProbability)) : 0,
    voiceTool: config.voiceTool === true,
    asrEnabled: config.asrEnabled !== false,
    asrLanguage:
      config.asrLanguage === 'zh' || config.asrLanguage === 'en' ? config.asrLanguage : 'auto',
  }
}

/** 取当前生效的语音配置；显式关掉的设置不会被老连接器复活 */
export async function resolveVoice(db: DB, ownerId: string): Promise<VoiceRuntime | null> {
  const row = await repo.readVoiceSettings(db, ownerId)
  if (row) {
    const runtime = mapRuntime(row)
    return runtime.enabled ? runtime : null
  }
  return legacyRuntime(db, ownerId)
}

export async function getVoiceSettings(db: DB, ownerId: string): Promise<VoiceSettings> {
  const row = await repo.readVoiceSettings(db, ownerId)
  if (row) {
    return repo.mapVoiceSettings(row, (enc) => {
      const secret = readSecrets(enc)
      return {
        apiKey: secret.apiKey ? maskSecret(secret.apiKey) : null,
        accessToken: secret.accessToken ? maskSecret(secret.accessToken) : null,
      }
    })
  }
  const legacy = await legacyRuntime(db, ownerId)
  if (!legacy) return repo.mapVoiceSettings(undefined, () => ({ apiKey: null, accessToken: null }))
  const preset = findVoicePreset(legacy.provider)
  return {
    ...repo.mapVoiceSettings(undefined, () => ({ apiKey: null, accessToken: null })),
    enabled: true,
    mode: legacy.mode,
    baseUrl: legacy.baseUrl,
    ttsVoice: legacy.ttsVoice,
    ttsInstruction: legacy.ttsInstruction || null,
    voiceProbability: legacy.voiceProbability,
    voiceTool: legacy.voiceTool,
    asrEnabled: legacy.asrEnabled,
    asrLanguage: legacy.asrLanguage,
    provider: preset.id,
    apiKeyMasked: legacy.apiKey ? maskSecret(legacy.apiKey) : null,
  }
}

/** 保存设置：密钥留空沿用旧密文；切换服务商时只保留新服务商需要的凭据 */
export async function saveVoiceSettings(
  db: DB,
  ownerId: string,
  patch: VoiceSettingsPatch,
): Promise<VoiceSettings> {
  const current = await repo.readVoiceSettings(db, ownerId)
  const currentRuntime = current ? mapRuntime(current) : await legacyRuntime(db, ownerId)
  const provider = patch.provider ?? currentRuntime?.provider ?? 'mimo'
  const preset = findVoicePreset(provider)
  const currentSecret = current ? readSecrets(current.secret_enc) : {}
  if (!current && currentRuntime?.apiKey) currentSecret.apiKey = currentRuntime.apiKey

  const secret: Record<string, string> = {}
  const keep = (key: 'apiKey' | 'accessToken'): void => {
    if (currentSecret[key]) secret[key] = currentSecret[key]
  }
  if (provider === 'mimo') keep('apiKey')
  if (provider === 'bailian') keep('apiKey')
  if (provider === 'volcengine') keep('accessToken')
  if (patch.apiKey?.trim() && provider !== 'volcengine') secret.apiKey = patch.apiKey.trim()
  if (patch.accessToken?.trim()) secret.accessToken = patch.accessToken.trim()

  const enabled = patch.enabled ?? currentRuntime?.enabled ?? true
  const appId = patch.appId === undefined ? (current?.app_id ?? null) : patch.appId
  const required = provider === 'volcengine' ? 'accessToken' : 'apiKey'
  if (!secret[required] && enabled) {
    throw err.validation(`${preset.label}需要填写${preset.credentialLabel}`)
  }
  if (provider === 'volcengine' && !appId) {
    throw err.validation('火山引擎需要填写 APP ID')
  }

  await repo.writeVoiceSettings(db, {
    userId: ownerId,
    provider,
    enabled,
    mode: patch.mode ?? currentRuntime?.mode ?? 'tool',
    baseUrl: patch.baseUrl?.trim() || currentRuntime?.baseUrl || preset.baseUrl,
    appId,
    cluster: patch.cluster === undefined ? (current?.cluster ?? null) : patch.cluster,
    asrCluster: patch.asrCluster === undefined ? (current?.asr_cluster ?? null) : patch.asrCluster,
    ttsModel: patch.ttsModel === undefined ? (current?.tts_model ?? null) : patch.ttsModel,
    ttsVoice: patch.ttsVoice === undefined ? (current?.tts_voice ?? null) : patch.ttsVoice,
    ttsInstruction:
      patch.ttsInstruction === undefined ? (current?.tts_instruction ?? null) : patch.ttsInstruction,
    asrModel: patch.asrModel === undefined ? (current?.asr_model ?? null) : patch.asrModel,
    secretEnc: encodeSecrets(secret),
    voiceProbability: patch.voiceProbability ?? currentRuntime?.voiceProbability ?? 0,
    voiceTool: patch.voiceTool ?? currentRuntime?.voiceTool ?? false,
    asrEnabled: patch.asrEnabled ?? currentRuntime?.asrEnabled ?? true,
    asrLanguage: patch.asrLanguage ?? currentRuntime?.asrLanguage ?? 'auto',
  })
  return getVoiceSettings(db, ownerId)
}

/* ------------------------------ 语音合成 ------------------------------ */

/** 火山引擎 v1 非流式合成：音频 base64 在 data 字段，code 3000 表示成功 */
async function synthesizeVolcengine(runtime: VoiceRuntime, text: string): Promise<VoiceAudio> {
  if (!runtime.accessToken) throw err.validation('请先填写火山引擎 Access Token')
  if (!runtime.appId) throw err.validation('请先填写火山引擎 APP ID')
  const url = `${runtime.baseUrl}/api/v1/tts`
  const payload = await fetchConnectorJson<{ code?: number; message?: string; data?: string }>(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer;${runtime.accessToken}`,
    },
    body: JSON.stringify({
      app: { appid: runtime.appId, token: runtime.accessToken, cluster: runtime.cluster },
      user: { uid: 'nenochat' },
      audio: { voice_type: runtime.ttsVoice, encoding: 'wav', rate: 24000 },
      request: { reqid: crypto.randomUUID(), text: text.slice(0, 1024), operation: 'query' },
    }),
    timeoutMs: 60_000,
    maxBytes: 16 * 1024 * 1024,
  })
  if (payload.code !== 3000 || !payload.data) {
    throw new ConnectorRequestError(payload.message || '火山引擎没有返回音频数据')
  }
  return { bytes: Buffer.from(payload.data, 'base64'), mime: 'audio/wav' }
}

/** 百炼 Qwen-Audio-TTS：非流式返回音频地址，data 为空时再下载一次 */
async function synthesizeBailian(runtime: VoiceRuntime, text: string): Promise<VoiceAudio> {
  if (!runtime.apiKey) throw err.validation('请先填写百炼 API Key')
  const url = `${runtime.baseUrl}/api/v1/services/audio/tts/SpeechSynthesizer`
  const payload = await fetchConnectorJson<{
    output?: { audio?: { data?: string; url?: string } }
    message?: string
  }>(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${runtime.apiKey}`,
    },
    body: JSON.stringify({
      model: runtime.ttsModel,
      input: { text: text.slice(0, 1024), voice: runtime.ttsVoice, format: 'wav', sample_rate: 24000 },
    }),
    timeoutMs: 60_000,
    maxBytes: 4 * 1024 * 1024,
  })
  const audio = payload.output?.audio
  if (audio?.data) return { bytes: Buffer.from(audio.data, 'base64'), mime: 'audio/wav' }
  if (!audio?.url) throw new ConnectorRequestError(payload.message || '百炼没有返回音频数据')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 60_000)
  try {
    const response = await fetch(audio.url, { signal: controller.signal })
    if (!response.ok) throw new ConnectorRequestError(`下载百炼音频失败：${response.status}`)
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length === 0) throw new ConnectorRequestError('百炼音频为空')
    return { bytes: buffer, mime: 'audio/wav' }
  } finally {
    clearTimeout(timer)
  }
}

/** MiMo 走 chat/completions 的 audio 输出，风格指令放在 user 消息 */
async function synthesizeMimo(runtime: VoiceRuntime, text: string): Promise<VoiceAudio> {
  if (!runtime.apiKey) throw err.validation('请先填写 MiMo API Key')
  const messages: Array<{ role: string; content: string }> = []
  if (runtime.ttsInstruction) messages.push({ role: 'user', content: runtime.ttsInstruction.slice(0, 500) })
  messages.push({ role: 'assistant', content: text.slice(0, 500) })
  const payload = await fetchConnectorJson<{
    choices?: Array<{ message?: { audio?: { data?: string } } }>
  }>(`${runtime.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${runtime.apiKey}` },
    body: JSON.stringify({
      model: runtime.ttsModel,
      messages,
      audio: { format: 'wav', voice: runtime.ttsVoice },
    }),
    timeoutMs: 60_000,
    maxBytes: 16 * 1024 * 1024,
  })
  const data = payload.choices?.[0]?.message?.audio?.data
  if (!data) throw new ConnectorRequestError('MiMo 没有返回音频数据')
  return { bytes: Buffer.from(data, 'base64'), mime: 'audio/wav' }
}

export async function synthesizeVoice(runtime: VoiceRuntime, text: string): Promise<VoiceAudio> {
  const target = text.trim()
  if (!target) throw err.validation('没有可合成的文本')
  if (runtime.provider === 'volcengine') return synthesizeVolcengine(runtime, target)
  if (runtime.provider === 'bailian') return synthesizeBailian(runtime, target)
  return synthesizeMimo(runtime, target)
}

/* ------------------------------ 语音识别 ------------------------------ */

export interface VoiceAsrInput {
  base64: string
  mime: string
}

function asrMime(mime: string): 'audio/wav' | 'audio/mpeg' {
  const clean = mime.split(';')[0]!.trim().toLowerCase()
  if (clean === 'audio/wav' || clean === 'audio/x-wav' || clean === 'audio/wave') return 'audio/wav'
  if (clean === 'audio/mpeg' || clean === 'audio/mp3') return 'audio/mpeg'
  throw err.validation('语音识别只支持 wav / mp3 音频')
}

function languageOf(runtime: VoiceRuntime): string | undefined {
  if (runtime.asrLanguage === 'zh') return 'zh'
  if (runtime.asrLanguage === 'en') return 'en'
  return undefined
}

async function transcribeMimo(runtime: VoiceRuntime, audio: VoiceAsrInput): Promise<string> {
  if (!runtime.apiKey) throw err.validation('请先填写 MiMo API Key')
  const mime = asrMime(audio.mime)
  const payload = await fetchConnectorJson<{
    choices?: Array<{ message?: { content?: string } }>
  }>(`${runtime.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${runtime.apiKey}` },
    body: JSON.stringify({
      model: runtime.asrModel,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'input_audio', input_audio: { data: `data:${mime};base64,${audio.base64}` } },
          ],
        },
      ],
      asr_options: { language: runtime.asrLanguage },
    }),
    timeoutMs: 60_000,
    maxBytes: 2 * 1024 * 1024,
  })
  return payload.choices?.[0]?.message?.content ?? ''
}

async function transcribeBailian(runtime: VoiceRuntime, audio: VoiceAsrInput): Promise<string> {
  if (!runtime.apiKey) throw err.validation('请先填写百炼 API Key')
  const mime = asrMime(audio.mime)
  const payload = await fetchConnectorJson<{
    choices?: Array<{ message?: { content?: string } }>
  }>(`${runtime.baseUrl}/compatible-mode/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${runtime.apiKey}` },
    body: JSON.stringify({
      model: runtime.asrModel,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'input_audio', input_audio: { data: `data:${mime};base64,${audio.base64}` } },
          ],
        },
      ],
      stream: false,
      ...(languageOf(runtime) ? { asr_options: { language: languageOf(runtime) } } : {}),
    }),
    timeoutMs: 60_000,
    maxBytes: 2 * 1024 * 1024,
  })
  return payload.choices?.[0]?.message?.content ?? ''
}

/** 火山引擎 WebSocket 二进制帧：4 字节头 + 4 字节大端长度 + payload */
function volcFrame(type: number, flags: number, serialization: number, payload: Buffer): Buffer {
  const header = Buffer.from([0x11, (type << 4) | flags, serialization << 4, 0x00])
  const size = Buffer.alloc(4)
  size.writeUInt32BE(payload.length)
  return Buffer.concat([header, size, payload])
}

async function transcribeVolcengine(runtime: VoiceRuntime, audio: VoiceAsrInput): Promise<string> {
  if (!runtime.accessToken) throw err.validation('请先填写火山引擎 Access Token')
  if (!runtime.appId) throw err.validation('请先填写火山引擎 APP ID')
  const bytes = Buffer.from(audio.base64, 'base64')
  if (bytes.length === 0) throw err.validation('没有可识别的音频')
  const url = 'wss://openspeech.bytedance.com/api/v2/asr'
  const reqid = crypto.randomUUID()
  const request = {
    app: { appid: runtime.appId, token: runtime.accessToken, cluster: runtime.asrCluster || 'volc_asr_general' },
    user: { uid: 'nenochat' },
    audio: { format: asrMime(audio.mime) === 'audio/mpeg' ? 'mp3' : 'wav', rate: 16000 },
    request: {
      reqid,
      sequence: 1,
      nbest: 1,
      workflow: 'audio_in,resample,partition,vad,fe,decode,itn,nlu_punctuate',
    },
  }
  return new Promise<string>((resolve, reject) => {
    // Node 的 WebSocket 实现支持第三个参数传请求头，DOM 类型只声明了两个参数
    const WebSocketWithHeaders = WebSocket as unknown as new (
      url: string,
      protocols: undefined,
      options: { headers: Record<string, string> },
    ) => WebSocket
    const ws = new WebSocketWithHeaders(url, undefined, {
      headers: { Authorization: `Bearer;${runtime.accessToken}` },
    })
    let done = false
    const timer = setTimeout(() => finish(new Error('语音识别超时')), 30_000)
    const finish = (error: Error | null, text = ''): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      ws.close()
      if (error) reject(error)
      else resolve(text)
    }
    ws.binaryType = 'arraybuffer'
    ws.onopen = () => {
      ws.send(volcFrame(0b0001, 0, 0b0001, Buffer.from(JSON.stringify(request))))
      ws.send(volcFrame(0b0010, 0b0010, 0b0000, bytes))
    }
    ws.onerror = () => finish(new ConnectorRequestError('连接火山引擎语音识别失败'))
    ws.onmessage = (event) => {
      try {
        const data = Buffer.from(event.data as ArrayBuffer)
        if (data.length < 8) return
        const type = data[1]! >> 4
        const serialization = data[2]! >> 4
        if (type !== 0b1001 || serialization !== 0b0001) return
        const size = data.readUInt32BE(4)
        const payload = JSON.parse(data.subarray(8, 8 + size).toString('utf8')) as {
          code?: number
          message?: string
          result?: Array<{ text?: string }>
        }
        if (payload.code === 1000) finish(null, payload.result?.[0]?.text ?? '')
        else if (payload.code && payload.code !== 1000) {
          finish(new ConnectorRequestError(payload.message || `火山引擎识别失败：${payload.code}`))
        }
      } catch {
        finish(new ConnectorRequestError('火山引擎返回了无法解析的识别结果'))
      }
    }
  })
}

export async function transcribeVoice(runtime: VoiceRuntime, audio: VoiceAsrInput): Promise<string> {
  const base64 = audio.base64.trim()
  if (!base64) throw err.validation('没有可识别的音频')
  if (runtime.provider === 'volcengine') return transcribeVolcengine(runtime, audio)
  if (runtime.provider === 'bailian') return transcribeBailian(runtime, audio)
  return transcribeMimo(runtime, audio)
}

/* ------------------------------ 自检与工具 ------------------------------ */

/** 连通性测试：真发一小段合成，开了识别再拿一段静音试一下上游 */
export async function testVoiceSettings(db: DB, ownerId: string): Promise<VoiceSettings> {
  const runtime = await resolveVoice(db, ownerId)
  let ok = true
  let message = ''
  try {
    if (!runtime) throw err.validation('还没有启用语音服务')
    const audio = await synthesizeVoice(runtime, '你好呀，很高兴认识你。')
    const seconds = wavDurationSeconds(audio.bytes)
    message = `${runtime.provider} 语音合成正常（约 ${seconds.toFixed(1)} 秒）`
    if (runtime.asrEnabled) {
      const silent = Buffer.alloc(44 + 16000, 0)
      silent.write('RIFF', 0, 'ascii')
      try {
        await transcribeVoice(runtime, {
          base64: silent.toString('base64'),
          mime: 'audio/wav',
        })
        message += '，识别接口可用'
      } catch (e) {
        message += `，识别接口不可用：${e instanceof Error ? e.message : '未知错误'}`
      }
    }
  } catch (e) {
    ok = false
    message = e instanceof Error ? e.message : '未知错误'
  }
  await repo.recordVoiceTest(db, ownerId, ok, message)
  return getVoiceSettings(db, ownerId)
}

export const SEND_VOICE_TOOL: ChatToolDef = {
  type: 'function',
  function: {
    name: 'connector_send_voice',
    description:
      '把一段话用语音发出来。想在文字回复之外额外说一句话，或用户要你语音说时调用。' +
      '文本要口语化、简短（一两句话），不要和文字回复完全重复。调用一次即可。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要念出来的内容，口语化，不超过 200 字' },
      },
      required: ['text'],
    },
  },
}

/** 工具模式的 send_voice：与连接器工具同名，由语音设置单独注册 */
export async function buildVoiceToolset(
  db: DB,
  ownerId: string,
  onVoiceRequest?: (text: string) => void,
): Promise<{ tools: ChatToolDef[]; call: (name: string, argsJson: string) => Promise<string>; enabled: boolean }> {
  const runtime = await resolveVoice(db, ownerId)
  const enabled = runtime?.mode === 'tool' && runtime.enabled
  return {
    enabled,
    tools: enabled ? [SEND_VOICE_TOOL] : [],
    call: async (name, argsJson) => {
      if (!enabled || name !== SEND_VOICE_TOOL.function.name) return `没有名为「${name}」的工具。`
      let text = ''
      try {
        text = String((JSON.parse(argsJson || '{}') as { text?: unknown }).text ?? '').trim()
      } catch {
        /* 参数不合法交给下面统一提示 */
      }
      if (!text) return '缺少 text 参数，请把要念出来的内容传进来。'
      onVoiceRequest?.(text.slice(0, 500))
      return '语音已登记，会在本轮回复结束后作为单独的语音消息发出。不要重复调用，也不用在文字里说明这件事。'
    },
  }
}
