import { z } from 'zod'
import { ConnectorPluginIdSchema } from '../connectors/spec'
import type { Connector } from '../entities'

/** 连接器类型：内置类型与外部插件 id 共用同一条规则 */
export const ConnectorTypeSchema = ConnectorPluginIdSchema

/** 非敏感配置：具体字段按连接器类型在服务端做二次校验；外部连接器的自定义字段原样保留 */
export const ConnectorConfigSchema = z.looseObject({
  mode: z.enum(['tool', 'keyword']).optional(),
  baseUrl: z.string().trim().max(512).nullable().optional(),
  count: z.number().int().min(1).max(20).nullable().optional(),
  maxComments: z.number().int().min(0).max(20).nullable().optional(),
  location: z.string().trim().max(128).nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  weatherAlways: z.boolean().optional(),
  weatherOnUserMessage: z.boolean().optional(),
  weatherOnMention: z.boolean().optional(),
  /** 关键词模式触发词，留空表示每次都注入 */
  keywords: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
  /** 关键词非空时也强制每次注入 */
  keywordAlways: z.boolean().optional(),
  /** MiMo TTS 预置音色 ID */
  ttsVoice: z.string().trim().max(64).nullable().optional(),
  /** MiMo TTS 风格指令（自然语言） */
  ttsInstruction: z.string().trim().max(1000).nullable().optional(),
  /** AI 回复按概率转语音，0-1 */
  voiceProbability: z.number().min(0).max(1).nullable().optional(),
  /** 允许 AI 用 [[voice]] 标记主动发语音 */
  voiceTool: z.boolean().optional(),
  /** 开放语音识别，缺省视为开启 */
  asrEnabled: z.boolean().optional(),
  /** MiMo ASR 识别语种，auto 交给模型判断 */
  asrLanguage: z.enum(['auto', 'zh', 'en']).optional(),
})

/** 敏感配置：创建/更新时随请求传入，服务端加密后只回掩码 */
export const ConnectorSecretSchema = z.object({
  apiKey: z.string().max(1024).optional(),
  cookie: z.string().max(8000).optional(),
})

export const ConnectorCreateSchema = z.object({
  type: ConnectorTypeSchema,
  name: z.string().trim().min(1).max(64),
  enabled: z.boolean().optional(),
  config: ConnectorConfigSchema.optional(),
  secret: ConnectorSecretSchema.optional(),
})

export const ConnectorPatchSchema = z.object({
  name: z.string().trim().min(1).max(64).optional(),
  enabled: z.boolean().optional(),
  config: ConnectorConfigSchema.optional(),
  secret: ConnectorSecretSchema.optional(),
})

export const ConnectorToggleSchema = z.object({
  enabled: z.boolean(),
})

export const ConnectorSearchSchema = z.object({
  query: z.string().trim().min(1).max(128),
})

export const ConnectorFetchSchema = z.object({
  url: z.string().trim().min(8).max(8192),
})

/**
 * 导入外部连接器：二选一。
 * - package：zip 包（含 connector.json 与入口模块）的 base64，供界面选择文件后直接上传；
 * - manifest + entry：清单对象与入口源码文本，供脚本或 curl 一步导入。
 */
export const ConnectorPluginImportSchema = z
  .object({
    package: z.string().trim().min(32).max(4_000_000).optional(),
    manifest: z.record(z.string(), z.unknown()).optional(),
    entry: z.string().min(1).max(1_000_000).optional(),
  })
  .refine((input) => Boolean(input.package) || Boolean(input.manifest && input.entry), {
    message: '需要提供 package（zip 的 base64），或同时提供 manifest 与 entry 源码',
  })

/** 语音识别请求：base64 音频 + MIME，上限对应上游 10MB 音频 */
export const AsrTranscribeSchema = z.object({
  base64: z.string().min(32).max(14_000_000),
  mime: z.string().trim().min(3).max(64),
})

/** B 站扫码登录：qrcodeKey 为 B 站返回的 32 位十六进制扫码密钥 */
export const BilibiliQrPollSchema = z.object({
  qrcodeKey: z.string().trim().regex(/^[0-9a-f]{32}$/i, '扫码密钥格式不正确'),
})

export type BilibiliQrPollInput = z.infer<typeof BilibiliQrPollSchema>

/** 扫码状态：wait 未扫 / scanned 已扫待确认 / expired 过期 / success 已登录 */
export type BilibiliQrStatus = 'wait' | 'scanned' | 'expired' | 'success'

export interface BilibiliQrGenerateResult {
  url: string
  qrcodeKey: string
  /** 二维码过期时间戳（毫秒） */
  expiresAt: number
}

export interface BilibiliQrPollResult {
  status: BilibiliQrStatus
  message: string
  /** 登录成功后写入的 B 站连接器；失败时为 null */
  connector: Connector | null
}

export const BilibiliPrepareSchema = z.object({
  url: z.string().trim().min(8).max(1024),
})

export const BilibiliSummaryQuerySchema = z.object({
  videoId: z.string().trim().min(1).max(32),
})

export const BilibiliSummarySaveSchema = z.object({
  videoId: z.string().trim().min(1).max(32),
  summary: z.string().trim().min(1).max(8000),
  model: z.string().max(128).optional(),
})

export const LinkPreviewQuerySchema = z.object({
  url: z.string().trim().min(8).max(1024),
})

/** 订阅源：url 可以是完整 feed 地址，也可以是 / 开头的 RSSHub 路由 */
export const RssFeedCreateSchema = z.object({
  name: z.string().trim().min(1).max(64),
  url: z.string().trim().min(1).max(2048),
  personaId: z.string().trim().min(1).max(64),
  enabled: z.boolean().optional(),
  intervalMinutes: z.number().int().min(5).max(1440).optional(),
  /** 逗号或空格分隔的关键词，空表示不过滤 */
  keywords: z.string().trim().max(512).nullable().optional(),
})

export const RssFeedPatchSchema = RssFeedCreateSchema.partial()

export type RssFeedCreateInput = z.infer<typeof RssFeedCreateSchema>
export type RssFeedPatchInput = z.infer<typeof RssFeedPatchSchema>

export type ConnectorCreateInput = z.infer<typeof ConnectorCreateSchema>
export type ConnectorPatchInput = z.infer<typeof ConnectorPatchSchema>
export type AsrTranscribeInput = z.infer<typeof AsrTranscribeSchema>
export type ConnectorPluginImportInput = z.infer<typeof ConnectorPluginImportSchema>
