import {
  connectorModeOf,
  renderBilibiliContext,
  renderPageToolResult,
  renderWebSearchToolResult,
  type ChatToolDef,
  type ConnectorActionMeta,
  type ConnectorConfig,
} from '@nenochat/shared'
import type { DB } from '../db'
import * as connectorService from './connector-service'
import * as bilibiliService from './bilibili-service'

/** 工具名统一加 connector_ 前缀，避免和 MCP 服务器上的同名工具撞车 */
export const CONNECTOR_TOOL_NAMES = {
  webSearch: 'connector_web_search',
  openWebpage: 'connector_open_webpage',
  bilibiliVideo: 'connector_bilibili_video',
  queryWeather: 'connector_query_weather',
  sendVoice: 'connector_send_voice',
} as const

const TOOL_LABELS: Record<string, string> = {
  [CONNECTOR_TOOL_NAMES.webSearch]: '联网搜索',
  [CONNECTOR_TOOL_NAMES.openWebpage]: '读取网页',
  [CONNECTOR_TOOL_NAMES.bilibiliVideo]: '读取 B 站视频',
  [CONNECTOR_TOOL_NAMES.queryWeather]: '查询天气',
  [CONNECTOR_TOOL_NAMES.sendVoice]: '发送语音',
}

export interface ConnectorToolsetOptions {
  /** 动作开始时回调：服务端用来推送实时进度 */
  onActionStart?: (kind: ConnectorActionMeta['kind']) => void
  /** 动作成功完成时回调 */
  onActionDone?: (action: ConnectorActionMeta) => void
  /** send_voice 登记：语音由调用方在本轮生成结束后落地 */
  onVoiceRequest?: (text: string) => void
}

export interface ConnectorToolset {
  /** 供上游 tools 字段使用的工具定义，只有工具模式的连接器才会注册 */
  tools: ChatToolDef[]
  /** 执行一次工具调用；失败以文本返回给模型，不中断生成 */
  call: (name: string, argsJson: string) => Promise<string>
  /** 调用名 → 中文展示名，用于实时进度提示 */
  labelOf: (name: string) => string
  /** 本轮成功执行过的连接器动作 */
  actions: () => ConnectorActionMeta[]
}

function configOf(row: { config: string }): ConnectorConfig {
  try {
    const parsed = JSON.parse(row.config || '{}') as ConnectorConfig
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function readString(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  return typeof value === 'string' ? value.trim() : ''
}

function parseArgs(argsJson: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(argsJson || '{}') as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

const TOOL_DEFS = {
  webSearch: {
    type: 'function',
    function: {
      name: CONNECTOR_TOOL_NAMES.webSearch,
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
  },
  openWebpage: {
    type: 'function',
    function: {
      name: CONNECTOR_TOOL_NAMES.openWebpage,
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
  },
  bilibiliVideo: {
    type: 'function',
    function: {
      name: CONNECTOR_TOOL_NAMES.bilibiliVideo,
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
  },
  queryWeather: {
    type: 'function',
    function: {
      name: CONNECTOR_TOOL_NAMES.queryWeather,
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
  },
  sendVoice: {
    type: 'function',
    function: {
      name: CONNECTOR_TOOL_NAMES.sendVoice,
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
  },
} satisfies Record<string, ChatToolDef>

/**
 * 按已启用连接器的调用方式组装 function calling 工具集。
 * 只有 mode='tool' 的连接器才注册工具；关键词模式仍由 connector-context 处理。
 */
export async function buildConnectorToolset(
  db: DB,
  ownerId: string,
  options: ConnectorToolsetOptions = {},
): Promise<ConnectorToolset> {
  const [searchRow, bilibiliRow, weatherRow, voiceRow] = await Promise.all([
    connectorService.enabledConnectorOfType(db, ownerId, 'deepseek_search'),
    connectorService.enabledConnectorOfType(db, ownerId, 'bilibili'),
    connectorService.enabledConnectorOfType(db, ownerId, 'heweather'),
    connectorService.enabledConnectorOfType(db, ownerId, 'mimo_tts'),
  ])

  const tools: ChatToolDef[] = []
  const executed: ConnectorActionMeta[] = []
  const useTool = (row: { config: string } | null): boolean =>
    row !== null && connectorModeOf(configOf(row)) === 'tool'

  if (useTool(searchRow)) tools.push(TOOL_DEFS.webSearch, TOOL_DEFS.openWebpage)
  if (useTool(bilibiliRow)) tools.push(TOOL_DEFS.bilibiliVideo)
  if (useTool(weatherRow)) tools.push(TOOL_DEFS.queryWeather)
  if (useTool(voiceRow)) tools.push(TOOL_DEFS.sendVoice)

  const record = (action: ConnectorActionMeta): void => {
    executed.push(action)
    options.onActionDone?.(action)
  }

  const runWebSearch = async (args: Record<string, unknown>): Promise<string> => {
    const query = readString(args, 'query')
    if (!query) return '缺少 query 参数，请用检索关键词重新调用。'
    if (!searchRow) return '搜索连接器已停用。'
    connectorService.takeRateLimit(`tool-search:${ownerId}`, 12, 60_000)
    options.onActionStart?.('web_search')
    const results = await connectorService.searchDeepSeek(searchRow, query)
    record({ kind: 'web_search', detail: query.slice(0, 40) })
    return renderWebSearchToolResult(query, results)
  }

  const runOpenWebpage = async (args: Record<string, unknown>): Promise<string> => {
    const url = readString(args, 'url')
    if (!/^https?:\/\//i.test(url)) return 'url 必须是完整的 http(s) 链接。'
    if (!searchRow) return '网页抓取连接器已停用。'
    connectorService.takeRateLimit(`tool-fetch:${ownerId}`, 12, 60_000)
    options.onActionStart?.('fetch')
    const page = await connectorService.fetchDeepSeekPage(searchRow, url)
    record({ kind: 'fetch', detail: page.title.trim() || url })
    return renderPageToolResult(page)
  }

  const runBilibili = async (args: Record<string, unknown>): Promise<string> => {
    const input = readString(args, 'video')
    if (!input) return '缺少 video 参数，请传 B 站链接或 BV 号。'
    options.onActionStart?.('bilibili')
    const material = await bilibiliService.prepareVideoMaterial(db, ownerId, input)
    if (!material) return 'B 站连接器不可用。'
    record({ kind: 'bilibili', detail: material.video.title })
    return renderBilibiliContext(material)
  }

  const runWeather = async (args: Record<string, unknown>): Promise<string> => {
    if (!weatherRow) return '天气连接器已停用。'
    const city = readString(args, 'city')
    connectorService.takeRateLimit(`tool-weather:${ownerId}`, 20, 60_000)
    options.onActionStart?.('weather')
    const block = await connectorService.fetchHeweather(weatherRow, city ? { location: city } : {})
    record({ kind: 'weather', detail: city || undefined })
    return block
  }

  const runSendVoice = async (args: Record<string, unknown>): Promise<string> => {
    const text = readString(args, 'text')
    if (!text) return '缺少 text 参数，请把要念出来的内容传进来。'
    if (!options.onVoiceRequest) return '当前环境不支持发语音。'
    options.onVoiceRequest(text.slice(0, 500))
    return '语音已登记，会在本轮回复结束后作为单独的语音消息发出。不要重复调用，也不用在文字里说明这件事。'
  }

  const call = async (name: string, argsJson: string): Promise<string> => {
    const args = parseArgs(argsJson)
    try {
      switch (name) {
        case CONNECTOR_TOOL_NAMES.webSearch:
          return await runWebSearch(args)
        case CONNECTOR_TOOL_NAMES.openWebpage:
          return await runOpenWebpage(args)
        case CONNECTOR_TOOL_NAMES.bilibiliVideo:
          return await runBilibili(args)
        case CONNECTOR_TOOL_NAMES.queryWeather:
          return await runWeather(args)
        case CONNECTOR_TOOL_NAMES.sendVoice:
          return await runSendVoice(args)
        default:
          return `没有名为「${name}」的工具。`
      }
    } catch (e) {
      return `工具执行失败：${e instanceof Error ? e.message : '未知错误'}`
    }
  }

  return {
    tools,
    call,
    labelOf: (name) => TOOL_LABELS[name] ?? name,
    actions: () => [...executed],
  }
}
