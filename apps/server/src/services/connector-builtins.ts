import {
  buildPageSummaryPrompt,
  DEFAULT_SEARCH_KEYWORDS,
  DEFAULT_WEATHER_KEYWORDS,
  findBilibiliInput,
  isBilibiliUrl,
  renderBilibiliContext,
  renderFetchedPagesContext,
  renderPageToolResult,
  renderWebSearchContext,
  renderWebSearchToolResult,
  shouldSearchWeb,
  extractUrls,
  matchesTriggerKeywords,
  type ChatToolDef,
  type ConnectorActionMeta,
  type ConnectorConfig,
  type ConnectorManifest,
  type FetchedPageSummary,
} from '@nenochat/shared'
import type { DB } from '../db'
import type { ConnectorRow } from '../db/repo/connectors'
import {
  DEFAULTS,
  fetchDeepSeekPage,
  fetchHeweather,
  mimoAsrEnabledOf,
  probeBilibili,
  probeRssHub,
  readConnectorSecret,
  searchDeepSeek,
  synthesizeMimoTts,
  takeRateLimit,
  transcribeMimoAsr,
  wavDurationSeconds,
  MIMO_DEFAULT_VOICE,
  type ConnectorSecret,
} from './connector-service'
import * as bilibiliService from './bilibili-service'
import { registerRuntime } from '../connectors/registry'
import type { BuiltinRuntimeInput, ConnectorInvocation, KeywordContribution } from '../connectors/types'
import { err } from '../util/errors'

/**
 * 内置连接器适配器。
 *
 * 这一层只做「把现有 service 函数包成统一运行时」，业务逻辑一行没搬：
 * 配置归一化、凭据校验、自检、工具调用、关键词钩子都复用原有实现，
 * 因此对外行为与改造前完全一致。
 */

function parseConfig(row: { config: string }): ConnectorConfig {
  try {
    const parsed = JSON.parse(row.config || '{}') as ConnectorConfig
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function secretOf(row: ConnectorRow): Record<string, string> {
  const secret = readConnectorSecret(row)
  const out: Record<string, string> = {}
  if (secret.apiKey) out.apiKey = secret.apiKey
  if (secret.cookie) out.cookie = secret.cookie
  return out
}

/* ------------------------------ 配置与凭据 ------------------------------ */

/** 与改造前一致的按类型补默认值逻辑 */
function normalizeBuiltinConfig(type: string, config: ConnectorConfig | undefined): ConnectorConfig {
  const base = DEFAULTS[type as keyof typeof DEFAULTS] ?? { baseUrl: '', count: 0, maxComments: 0 }
  const merged: ConnectorConfig = {
    mode: config?.mode === 'keyword' ? 'keyword' : 'tool',
    baseUrl: config?.baseUrl?.trim() || base.baseUrl || null,
    count:
      config?.count === undefined || config.count === null
        ? type === 'deepseek_search'
          ? base.count
          : null
        : Math.min(20, Math.max(1, Math.round(config.count))),
    maxComments:
      config?.maxComments === undefined || config.maxComments === null
        ? base.maxComments
        : Math.min(20, Math.max(0, Math.round(config.maxComments))),
  }
  // 老配置没有 keywords 字段时用内置词补齐，首次配置即预填；用户清空数组后变成每次都触发
  if (type === 'deepseek_search' || type === 'heweather') {
    merged.keywords =
      config?.keywords === undefined
        ? [...(type === 'deepseek_search' ? DEFAULT_SEARCH_KEYWORDS : DEFAULT_WEATHER_KEYWORDS)]
        : config.keywords.filter((item) => typeof item === 'string' && item.trim().length > 0)
    merged.keywordAlways = config?.keywordAlways ?? false
  }
  if (type === 'heweather') {
    merged.location = config?.location?.trim() || null
    merged.latitude = config?.latitude ?? null
    merged.longitude = config?.longitude ?? null
    merged.weatherAlways = config?.weatherAlways ?? false
    merged.weatherOnUserMessage = config?.weatherOnUserMessage ?? false
    merged.weatherOnMention = config?.weatherOnMention ?? true
  }
  if (type === 'mimo') {
    merged.ttsVoice = config?.ttsVoice?.trim() || MIMO_DEFAULT_VOICE
    merged.ttsInstruction = config?.ttsInstruction?.trim() || null
    merged.voiceProbability = Math.min(1, Math.max(0, config?.voiceProbability ?? 0))
    merged.voiceTool = config?.voiceTool ?? false
    merged.asrEnabled = config?.asrEnabled ?? true
    merged.asrLanguage =
      config?.asrLanguage === 'zh' || config?.asrLanguage === 'en' ? config.asrLanguage : 'auto'
  }
  return merged
}

function assertBuiltinSecret(type: string, secret: Record<string, string>): void {
  if (type === 'deepseek_search' && !secret.apiKey?.trim()) {
    throw err.validation('DeepSeek 搜索连接器需要填写 API Key')
  }
  if (type === 'heweather' && !secret.apiKey?.trim()) {
    throw err.validation('和风天气连接器需要填写 API Key')
  }
  if (type === 'mimo' && !secret.apiKey?.trim()) {
    throw err.validation('MiMo 语音连接器需要填写 API Key')
  }
}

function mergeSecret(next: Record<string, string>, current: Record<string, string>): Record<string, string> {
  const merged: Record<string, string> = { ...current }
  for (const [key, value] of Object.entries(next)) {
    if (value !== undefined) merged[key] = value
  }
  return merged
}

/* ------------------------------ 工具定义 ------------------------------ */

const WEB_SEARCH_TOOL: ChatToolDef = {
  type: 'function',
  function: {
    name: 'connector_web_search',
    description:
      '联网检索网页资料。遇到需要最新信息、具体事实、新闻、价格、人物近况、你不确定的知识时调用；' +
      '一次只查一个明确主题，需要多个主题就多调几次。不要用它查你本来就会的常识。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词，尽量具体，可以带时间范围' },
      },
      required: ['query'],
    },
  },
}

const OPEN_WEBPAGE_TOOL: ChatToolDef = {
  type: 'function',
  function: {
    name: 'connector_open_webpage',
    description:
      '读取一个网页的正文。用户给了链接、或搜索结果里的某条需要看全文时调用；正文很长，只取你需要的信息。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '完整的 http(s) 链接' },
      },
      required: ['url'],
    },
  },
}

const BILIBILI_TOOL: ChatToolDef = {
  type: 'function',
  function: {
    name: 'connector_bilibili_video',
    description:
      '读取 B 站视频信息：标题、简介、字幕转写与热评。用户发来 B 站链接、BV 号，' +
      '或让你讲某个视频讲了什么时调用。没有字幕时只有标题、简介与热评，不要假装看过画面。',
    parameters: {
      type: 'object',
      properties: {
        video: { type: 'string', description: 'B 站视频链接、短链或 BV/av 号' },
      },
      required: ['video'],
    },
  },
}

const WEATHER_TOOL: ChatToolDef = {
  type: 'function',
  function: {
    name: 'connector_query_weather',
    description:
      '查询实时天气与未来几天预报。用户问天气、气温、要不要带伞、穿什么时调用；' +
      '不填城市就查默认城市。',
    parameters: {
      type: 'object',
      properties: {
        city: { type: 'string', description: '城市名或和风天气 Location ID，留空用默认城市' },
      },
    },
  },
}

const VOICE_TOOL: ChatToolDef = {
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

/* ------------------------------ 清单 ------------------------------ */

const MANIFESTS: Record<string, ConnectorManifest> = {
  deepseek_search: {
    id: 'deepseek_search',
    name: 'DeepSeek 搜索',
    version: '1.0.0',
    apiVersion: 1,
    description: '接入 DeepSeek 网页搜索与正文抓取，让 AI 能检索最新资料',
    modes: ['tool', 'keyword'],
    permissions: { network: ['api.deepseek.com', '*.deepseek.com'], readMessage: true },
    config: [
      { key: 'baseUrl', label: '接口地址', type: 'url', default: 'https://api.deepseek.com' },
      { key: 'count', label: '结果条数', type: 'number', default: 5, min: 1, max: 20 },
    ],
    secrets: [{ key: 'apiKey', label: 'API Key', required: true }],
    tools: [
      { name: 'web_search', description: '联网检索网页资料' },
      { name: 'open_webpage', description: '读取网页正文' },
    ],
  },
  bilibili: {
    id: 'bilibili',
    name: '哔哩哔哩',
    version: '1.0.0',
    apiVersion: 1,
    description: '识别聊天里的 B 站链接，抓取视频信息、字幕并生成总结',
    modes: ['tool', 'keyword'],
    permissions: { network: ['api.bilibili.com', '*.bilibili.com', 'b23.tv', 'bili2233.cn'], readMessage: true },
    config: [{ key: 'maxComments', label: '热评条数', type: 'number', default: 8, min: 0, max: 20 }],
    secrets: [{ key: 'cookie', label: '登录 Cookie' }],
    tools: [{ name: 'bilibili_video', description: '读取 B 站视频信息与字幕' }],
  },
  heweather: {
    id: 'heweather',
    name: '和风天气',
    version: '1.0.0',
    apiVersion: 1,
    description: '接入和风天气实时天气与三日预报',
    modes: ['tool', 'keyword'],
    permissions: {
      network: ['api.qweather.com', 'devapi.qweather.com', '*.qweatherapi.com'],
      readMessage: true,
    },
    config: [
      { key: 'baseUrl', label: 'API 地址', type: 'url', default: 'https://api.qweather.com/v7' },
      { key: 'location', label: '默认城市', type: 'string' },
      { key: 'latitude', label: '纬度', type: 'number', min: -90, max: 90 },
      { key: 'longitude', label: '经度', type: 'number', min: -180, max: 180 },
      { key: 'weatherAlways', label: '每次对话都注入天气', type: 'boolean', default: false },
      { key: 'weatherOnMention', label: '提到天气时注入', type: 'boolean', default: true },
    ],
    secrets: [{ key: 'apiKey', label: 'API Key', required: true }],
    tools: [{ name: 'query_weather', description: '查询实时天气与预报' }],
  },
  mimo: {
    id: 'mimo',
    name: 'MiMo 语音',
    version: '1.0.0',
    apiVersion: 1,
    description: '接入小米 MiMo：语音合成与语音识别',
    modes: ['tool', 'keyword'],
    permissions: { network: ['api.xiaomimimo.com', '*.xiaomimimo.com'], readMessage: false },
    config: [
      { key: 'baseUrl', label: '接口地址', type: 'url', default: 'https://api.xiaomimimo.com/v1' },
      { key: 'ttsVoice', label: '音色', type: 'string', default: 'mimo_default' },
      { key: 'voiceProbability', label: '发语音概率', type: 'number', min: 0, max: 1, default: 0 },
      { key: 'asrEnabled', label: '开启语音识别', type: 'boolean', default: true },
    ],
    secrets: [{ key: 'apiKey', label: 'API Key', required: true }],
    tools: [{ name: 'send_voice', description: '用语音发一句话' }],
  },
  rsshub: {
    id: 'rsshub',
    name: 'RSS 订阅',
    version: '1.0.0',
    apiVersion: 1,
    description: '给 AI 攒一份话题素材，主动开口时有的聊',
    modes: ['tool'],
    permissions: { network: ['*'], readMessage: false },
    config: [{ key: 'baseUrl', label: '实例地址', type: 'url', default: 'https://rsshub.app' }],
    secrets: [],
    tools: [],
  },
}

/* ------------------------------ 关键词钩子 ------------------------------ */

/** B 站：消息里带链接或 BV 号就自动抓取并注入 */
async function bilibiliKeyword(
  inv: ConnectorInvocation,
  input: { db: DB; text: string; summarize?: (p: string) => Promise<{ text: string }>; onActionStart?: (k: ConnectorActionMeta['kind']) => void; onActionDone?: (a: ConnectorActionMeta) => void },
): Promise<KeywordContribution | null> {
  const videoInput = findBilibiliInput(input.text)
  if (!videoInput) return null
  try {
    input.onActionStart?.('bilibili')
    const material = await bilibiliService.prepareVideoMaterial(input.db, inv.ownerId, videoInput)
    if (!material) return null
    if (input.summarize) {
      await bilibiliService.ensureVideoSummary(input.db, inv.ownerId, material, input.summarize)
    }
    const action: ConnectorActionMeta = { kind: 'bilibili', detail: material.video.title }
    input.onActionDone?.(action)
    return { context: renderBilibiliContext(material), actions: [action] }
  } catch {
    return null
  }
}

/** 天气：按开关与关键词命中注入 */
async function weatherKeyword(
  inv: ConnectorInvocation,
  input: { text: string; onActionStart?: (k: ConnectorActionMeta['kind']) => void; onActionDone?: (a: ConnectorActionMeta) => void },
): Promise<KeywordContribution | null> {
  const rawConfig = parseConfig(inv.row)
  const config = normalizeBuiltinConfig('heweather', rawConfig)
  const mentioned = matchesTriggerKeywords(
    input.text,
    config.keywords ?? DEFAULT_WEATHER_KEYWORDS,
    config.keywordAlways,
  )
  // 老配置关掉过「提到天气时注入」且没设置关键词时，保持不注入
  const legacyMentionOff = rawConfig.keywords === undefined && rawConfig.weatherOnMention === false
  if (!(config.weatherAlways || (mentioned && !legacyMentionOff))) return null
  const action: ConnectorActionMeta = { kind: 'weather' }
  input.onActionStart?.('weather')
  try {
    const block = await fetchHeweather(inv.row)
    if (!block) return null
    return { context: block, actions: [action] }
  } catch {
    return null
  } finally {
    input.onActionDone?.(action)
  }
}

/** 搜索：抓取消息里的链接 + 明确检索意图两条路径 */
async function searchKeyword(
  inv: ConnectorInvocation,
  input: {
    db: DB
    text: string
    summarize?: (p: string) => Promise<{ text: string }>
    onActionStart?: (k: ConnectorActionMeta['kind']) => void
    onActionDone?: (a: ConnectorActionMeta) => void
  },
): Promise<KeywordContribution | null> {
  const actions: ConnectorActionMeta[] = []
  let context: string | null = null
  let fetchContext: string | null = null

  const pageUrls = extractUrls(input.text)
    .filter((url) => !isBilibiliUrl(url))
    .slice(0, 3)

  if (pageUrls.length > 0 && input.summarize) {
    try {
      input.onActionStart?.('fetch')
      takeRateLimit(`ai-fetch:${inv.ownerId}`, 20, 60_000)
      const summaries: FetchedPageSummary[] = []
      for (const url of pageUrls) {
        try {
          const page = await fetchDeepSeekPage(inv.row, url)
          const summarized = await input.summarize(buildPageSummaryPrompt(page))
          summaries.push({
            url: page.url,
            title: page.title,
            summary: summarized.text.trim() || page.content,
          })
        } catch {
          /* 单条抓取/总结失败不影响其他链接 */
        }
      }
      fetchContext = renderFetchedPagesContext(summaries) || null
      if (summaries.length > 0) {
        const action: ConnectorActionMeta = { kind: 'fetch', detail: `${summaries.length} 个网页` }
        actions.push(action)
        input.onActionDone?.(action)
      }
    } catch {
      /* 连接器不可用或限流时静默跳过 */
    }
  }

  const searchConfig = normalizeBuiltinConfig('deepseek_search', parseConfig(inv.row))
  if (shouldSearchWeb(input.text, searchConfig.keywords, searchConfig.keywordAlways)) {
    try {
      input.onActionStart?.('web_search')
      takeRateLimit(`ai-search:${inv.ownerId}`, 20, 60_000)
      const results = await searchDeepSeek(inv.row, input.text)
      const block = renderWebSearchContext(input.text, results)
      if (block) {
        context = block
        const action: ConnectorActionMeta = { kind: 'web_search' }
        actions.push(action)
        input.onActionDone?.(action)
      }
    } catch {
      /* 搜索失败降级为不注入 */
    }
  }

  if (!context && !fetchContext && actions.length === 0) return null
  return { context, fetchContext, actions }
}

/* ------------------------------ 运行时 ------------------------------ */

function baseRuntime(id: keyof typeof MANIFESTS): Pick<
  BuiltinRuntimeInput,
  'normalizeConfig' | 'validateSecrets'
> {
  return {
    normalizeConfig: (raw, base) =>
      normalizeBuiltinConfig(id, { ...(base ?? {}), ...(raw ?? {}) } as ConnectorConfig),
    validateSecrets: (next, current) => assertBuiltinSecret(id, mergeSecret(next, current)),
  }
}

const BUILTINS: BuiltinRuntimeInput[] = [
  {
    id: 'deepseek_search',
    manifest: MANIFESTS.deepseek_search!,
    toolDefs: [WEB_SEARCH_TOOL, OPEN_WEBPAGE_TOOL],
    toolMap: new Map([
      ['connector_web_search', 'web_search'],
      ['connector_open_webpage', 'open_webpage'],
    ]),
    toolLabels: { connector_web_search: '联网搜索', connector_open_webpage: '读取网页' },
    toolOrder: 10,
    keywordPriority: 30,
    ...baseRuntime('deepseek_search'),
    test: async (inv) => {
      const results = await searchDeepSeek(inv.row, 'DeepSeek', 1)
      return { ok: true, message: `连接成功，返回 ${results.length} 条结果` }
    },
    callTool: async (inv, toolName, args, ctx) => {
      const read = (key: string): string => (typeof args[key] === 'string' ? String(args[key]).trim() : '')
      if (toolName === 'connector_web_search') {
        const query = read('query')
        if (!query) return '缺少 query 参数，请用检索关键词重新调用。'
        takeRateLimit(`tool-search:${ctx.ownerId}`, 12, 60_000)
        ctx.onActionStart?.('web_search')
        const results = await searchDeepSeek(inv.row, query)
        ctx.record({ kind: 'web_search', detail: query.slice(0, 40) })
        return renderWebSearchToolResult(query, results)
      }
      const url = read('url')
      if (!/^https?:\/\//i.test(url)) return 'url 必须是完整的 http(s) 链接。'
      takeRateLimit(`tool-fetch:${ctx.ownerId}`, 12, 60_000)
      ctx.onActionStart?.('fetch')
      const page = await fetchDeepSeekPage(inv.row, url)
      ctx.record({ kind: 'fetch', detail: page.title.trim() || url })
      return renderPageToolResult(page)
    },
    keyword: async (inv, input) => searchKeyword(inv, input),
  },
  {
    id: 'bilibili',
    manifest: MANIFESTS.bilibili!,
    toolDefs: [BILIBILI_TOOL],
    toolMap: new Map([['connector_bilibili_video', 'bilibili_video']]),
    toolLabels: { connector_bilibili_video: '读取 B 站视频' },
    toolOrder: 20,
    keywordPriority: 20,
    ...baseRuntime('bilibili'),
    test: async (inv) => probeBilibili(secretOf(inv.row)),
    callTool: async (inv, _toolName, args, ctx) => {
      const input = typeof args.video === 'string' ? args.video.trim() : ''
      if (!input) return '缺少 video 参数，请传 B 站链接或 BV 号。'
      ctx.onActionStart?.('bilibili')
      const material = await bilibiliService.prepareVideoMaterial(ctx.db, inv.ownerId, input)
      if (!material) return 'B 站连接器不可用。'
      ctx.record({ kind: 'bilibili', detail: material.video.title })
      return renderBilibiliContext(material)
    },
    keyword: async (inv, input) => bilibiliKeyword(inv, input),
  },
  {
    id: 'heweather',
    manifest: MANIFESTS.heweather!,
    toolDefs: [WEATHER_TOOL],
    toolMap: new Map([['connector_query_weather', 'query_weather']]),
    toolLabels: { connector_query_weather: '查询天气' },
    toolOrder: 30,
    keywordPriority: 10,
    ...baseRuntime('heweather'),
    test: async (inv) => {
      await fetchHeweather(inv.row)
      return { ok: true, message: '连接成功，天气数据获取正常' }
    },
    callTool: async (inv, _toolName, args, ctx) => {
      const city = typeof args.city === 'string' ? args.city.trim() : ''
      takeRateLimit(`tool-weather:${ctx.ownerId}`, 20, 60_000)
      ctx.onActionStart?.('weather')
      const block = await fetchHeweather(inv.row, city ? { location: city } : {})
      ctx.record({ kind: 'weather', detail: city || undefined })
      return block
    },
    keyword: async (inv, input) => weatherKeyword(inv, input),
  },
  {
    id: 'mimo',
    manifest: MANIFESTS.mimo!,
    toolDefs: [VOICE_TOOL],
    toolMap: new Map([['connector_send_voice', 'send_voice']]),
    toolLabels: { connector_send_voice: '发送语音' },
    toolOrder: 40,
    keywordPriority: 40,
    ...baseRuntime('mimo'),
    test: async (inv) => {
      const audio = await synthesizeMimoTts(inv.row, '你好呀，很高兴认识你。')
      const seconds = wavDurationSeconds(audio.bytes)
      if (seconds <= 0) return { ok: false, message: '连接成功，但语音合成返回的音频为空' }
      if (!mimoAsrEnabledOf(inv.row)) {
        return {
          ok: true,
          message: `连接成功，语音合成正常（试听片段 ${seconds.toFixed(1)} 秒），语音识别已关闭`,
        }
      }
      const text = await transcribeMimoAsr(inv.row, {
        base64: silentWav().toString('base64'),
        mime: 'audio/wav',
      })
      return {
        ok: true,
        message: `连接成功，合成正常（${seconds.toFixed(1)} 秒），识别接口可用${
          text ? `（试听转写：${text.slice(0, 40)}）` : ''
        }`,
      }
    },
    callTool: async (_inv, _toolName, args, ctx) => {
      const text = typeof args.text === 'string' ? args.text.trim() : ''
      if (!text) return '缺少 text 参数，请把要念出来的内容传进来。'
      if (!ctx.onVoiceRequest) return '当前环境不支持发语音。'
      ctx.onVoiceRequest(text.slice(0, 500))
      return '语音已登记，会在本轮回复结束后作为单独的语音消息发出。不要重复调用，也不用在文字里说明这件事。'
    },
  },
  {
    id: 'rsshub',
    manifest: MANIFESTS.rsshub!,
    toolDefs: [],
    toolMap: new Map(),
    toolLabels: {},
    toolOrder: 50,
    keywordPriority: 50,
    ...baseRuntime('rsshub'),
    test: async (inv) => probeRssHub(inv.row),
  },
]

/** 生成一段静音 WAV，仅用于测试语音识别接口可达性 */
function silentWav(seconds = 0.5, sampleRate = 16_000): Buffer {
  const dataSize = Math.floor(seconds * sampleRate) * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataSize, 40)
  return buf
}

/** 把内置连接器注册进注册表；重复调用是幂等的 */
export function registerBuiltinConnectors(): void {
  for (const input of BUILTINS) {
    registerRuntime({
      ...input,
      kind: 'builtin',
      status: 'ready',
      statusMessage: null,
      installedAt: null,
    })
  }
}

/** 内置连接器的清单，供文档与测试引用 */
export const BUILTIN_MANIFESTS = MANIFESTS

/** 供外部调用方判断某类型是否为内置 */
export function isBuiltinConnector(id: string): boolean {
  return id in MANIFESTS
}

