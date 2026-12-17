import {
  API_PREFIX,
  type BilibiliQrGenerateResult,
  type BilibiliQrPollResult,
  type BilibiliVideoMaterial,
  type Connector,
  type ConnectorPluginView,
  type ConnectorSearchResult,
  type ConnectorType,
  type FetchedPage,
  type LinkPreview,
  type RssFeed,
} from '@nenochat/shared'
import { http } from './http'

const p = (path: string): string => `${API_PREFIX}${path}`

export interface ConnectorInput {
  type: ConnectorType
  name: string
  enabled?: boolean
  config?: {
    /** 外部连接器的自定义配置键 */
    [key: string]: unknown
    mode?: 'tool' | 'keyword'
    baseUrl?: string | null
    count?: number | null
    maxComments?: number | null
    location?: string | null
    latitude?: number | null
    longitude?: number | null
    weatherAlways?: boolean
    weatherOnUserMessage?: boolean
    weatherOnMention?: boolean
    keywords?: string[]
    keywordAlways?: boolean
    ttsVoice?: string | null
    ttsInstruction?: string | null
    voiceProbability?: number | null
    voiceTool?: boolean
    asrEnabled?: boolean
    asrLanguage?: 'auto' | 'zh' | 'en'
  }
  secret?: {
    apiKey?: string
    cookie?: string
    /** 外部连接器的自定义凭据键 */
    [key: string]: string | undefined
  }
}

export interface ConnectorPluginImportBody {
  /** zip 包的 base64 */
  package?: string
  /** 直接提交清单与入口源码 */
  manifest?: Record<string, unknown>
  entry?: string
}

export const connectorApi = {
  list: () => http.get<{ connectors: Connector[] }>(p('/connectors')),
  create: (body: ConnectorInput) => http.post<{ connector: Connector }>(p('/connectors'), body),
  update: (id: string, body: Partial<Omit<ConnectorInput, 'type'>>) =>
    http.patch<{ connector: Connector }>(p(`/connectors/${id}`), body),
  remove: (id: string) => http.delete<{ ok: boolean }>(p(`/connectors/${id}`)),
  toggle: (id: string, enabled: boolean) =>
    http.post<{ connector: Connector }>(p(`/connectors/${id}/toggle`), { enabled }),
  test: (id: string) =>
    http.post<{ connector: Connector; ok: boolean; message: string }>(p(`/connectors/${id}/test`)),

  /* ------------------------ 连接器插件 ------------------------ */

  /** 插件目录与导入开关 */
  plugins: () =>
    http.get<{ plugins: ConnectorPluginView[]; importEnabled: boolean }>(p('/connectors/plugins')),

  /** 导入外部连接器（仅管理员） */
  importPlugin: (body: ConnectorPluginImportBody) =>
    http.post<{ plugin: ConnectorPluginView }>(p('/connectors/plugins/import'), body),

  /** 卸载外部连接器（仅管理员） */
  uninstallPlugin: (id: string) =>
    http.delete<{ ok: boolean }>(p(`/connectors/plugins/${id}`)),

  /** 兼容旧调用：网页搜索已独立到 webSearchApi，这里只是转发 */
  search: (query: string) =>
    http.post<{ results: ConnectorSearchResult[] }>(p('/connectors/search'), { query }),

  /** 语音识别：把录音（base64 wav/mp3）转成文字 */
  transcribe: (body: { base64: string; mime: string }) =>
    http.post<{ text: string }>(p('/connectors/asr/transcribe'), body),

  weather: () => http.get<{ weather: string }>(p('/connectors/heweather/current')),

  /** 兼容旧调用：网页正文现在走通用抓取，不依赖任何搜索服务商 */
  fetchPage: (url: string) =>
    http.post<{ page: FetchedPage }>(p('/connectors/deepseek/fetch'), { url }),

  /** 扫码登录 B 站：申请二维码，客户端本地渲染 */
  generateBilibiliQr: () =>
    http.post<BilibiliQrGenerateResult>(p('/connectors/bilibili/qrcode/generate')),

  /** 扫码登录 B 站：轮询扫码状态，成功后服务端自动写入 Cookie */
  pollBilibiliQr: (qrcodeKey: string) =>
    http.post<BilibiliQrPollResult>(p('/connectors/bilibili/qrcode/poll'), { qrcodeKey }),

  /** 抓取 B 站视频材料；服务端会做缓存 */
  prepareBilibili: (url: string) =>
    http.post<{ material: BilibiliVideoMaterial }>(p('/connectors/bilibili/prepare'), { url }),

  /** 本机密钥模式：本地总结完成后回传缓存 */
  saveBilibiliSummary: (body: { videoId: string; summary: string; model?: string }) =>
    http.post<{ ok: boolean }>(p('/connectors/bilibili/summaries'), body),

  /** 读取已缓存的视频总结 */
  bilibiliSummary: (videoId: string) =>
    http.get<{ summary: string | null; updatedAt: number | null }>(
      p('/connectors/bilibili/summary'),
      { query: { videoId } },
    ),

  /** 链接卡片元信息（服务端抓取并缓存） */
  linkPreview: (url: string) =>
    http.get<{ preview: LinkPreview | null }>(p('/connectors/link-preview'), { query: { url } }),

  /* ------------------------ RSS 素材池 ------------------------ */

  rssFeeds: () => http.get<{ feeds: RssFeed[] }>(p('/connectors/rss/feeds')),
  createRssFeed: (body: RssFeedInput) =>
    http.post<{ feed: RssFeed }>(p('/connectors/rss/feeds'), body),
  updateRssFeed: (id: string, body: Partial<RssFeedInput>) =>
    http.patch<{ feed: RssFeed }>(p(`/connectors/rss/feeds/${id}`), body),
  removeRssFeed: (id: string) => http.delete<{ ok: boolean }>(p(`/connectors/rss/feeds/${id}`)),
  /** 立即拉一次，用于验证地址与查看命中条数 */
  pollRssFeed: (id: string) =>
    http.post<{ feed: RssFeed }>(p(`/connectors/rss/feeds/${id}/poll`)),
}

export interface RssFeedInput {
  name: string
  url: string
  personaId: string
  enabled?: boolean
  intervalMinutes?: number
  keywords?: string | null
}
