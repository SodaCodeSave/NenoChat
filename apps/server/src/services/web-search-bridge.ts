import {
  buildPageSummaryPrompt,
  extractUrls,
  isBilibiliUrl,
  renderFetchedPagesContext,
  renderPageToolResult,
  renderWebSearchContext,
  renderWebSearchToolResult,
  shouldSearchWeb,
  type ChatToolDef,
  type ConnectorActionMeta,
  type FetchedPageSummary,
} from '@nenochat/shared'
import type { DB } from '../db'
import type {
  KeywordContribution,
  ToolCallContext,
} from '../connectors/types'
import { takeRateLimit } from './connector-service'
import {
  extractPageText,
  fetchWebPage,
  resolveWebSearch,
  searchWithResolved,
  type WebSearchResolved,
} from './web-search-service'

/**
 * 网络搜索接入 AI 的桥接层。
 * 工具名沿用 connector_web_search / connector_open_webpage，模型侧行为不变；
 * 关键词模式负责检索命中与消息里链接的正文抓取，两块互不依赖。
 */

export const WEB_SEARCH_TOOL: ChatToolDef = {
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

export const OPEN_WEBPAGE_TOOL: ChatToolDef = {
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

export const WEB_SEARCH_TOOL_NAMES = new Set([
  WEB_SEARCH_TOOL.function.name,
  OPEN_WEBPAGE_TOOL.function.name,
])

export interface WebSearchToolset {
  tools: ChatToolDef[]
  has: (name: string) => boolean
  call: (name: string, argsJson: string, ctx: ToolCallContext) => Promise<string>
  labelOf: (name: string) => string
}

function parseArgs(argsJson: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(argsJson || '{}') as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function readText(args: Record<string, unknown>, key: string): string {
  return typeof args[key] === 'string' ? String(args[key]).trim() : ''
}

/** 工具模式下供上游注册的 web search 工具集；未配置或关键词模式时为空 */
export async function buildWebSearchToolset(db: DB, ownerId: string): Promise<WebSearchToolset> {
  const resolved = await resolveWebSearch(db, ownerId)
  const empty: WebSearchToolset = {
    tools: [],
    has: () => false,
    call: async () => '当前没有启用网络搜索工具。',
    labelOf: (name) => name,
  }
  if (!resolved || resolved.setting.config.mode !== 'tool') return empty

  const labels: Record<string, string> = {
    connector_web_search: '联网搜索',
    connector_open_webpage: '读取网页',
  }
  return {
    tools: [WEB_SEARCH_TOOL, OPEN_WEBPAGE_TOOL],
    has: (name) => WEB_SEARCH_TOOL_NAMES.has(name),
    labelOf: (name) => labels[name] ?? name,
    call: async (name, argsJson, ctx) => {
      const args = parseArgs(argsJson)
      if (name === WEB_SEARCH_TOOL.function.name) {
        const query = readText(args, 'query')
        if (!query) return '缺少 query 参数，请用检索关键词重新调用。'
        takeRateLimit(`tool-web-search:${ownerId}`, 12, 60_000)
        ctx.onActionStart?.('web_search')
        const results = await searchWithResolved(resolved, query)
        ctx.record({ kind: 'web_search', detail: query.slice(0, 40) })
        return renderWebSearchToolResult(query, results)
      }
      const url = readText(args, 'url')
      if (!/^https?:\/\//i.test(url)) return 'url 必须是完整的 http(s) 链接。'
      takeRateLimit(`tool-web-fetch:${ownerId}`, 12, 60_000)
      ctx.onActionStart?.('fetch')
      const page = await fetchWebPage(url)
      ctx.record({ kind: 'fetch', detail: page.title.trim() || url })
      return renderPageToolResult(page)
    },
  }
}

export interface WebSearchContextInput {
  db: DB
  text: string
  summarize?: (prompt: string) => Promise<{ text: string }>
  onActionStart?: (kind: ConnectorActionMeta['kind']) => void
  onActionDone?: (action: ConnectorActionMeta) => void
}

/** 关键词模式的联网检索：与旧搜索连接器行为一致，链接正文走通用抓取 */
export async function buildWebSearchContext(
  db: DB,
  ownerId: string,
  input: WebSearchContextInput,
): Promise<KeywordContribution | null> {
  const resolved: WebSearchResolved | null = await resolveWebSearch(db, ownerId)
  if (!resolved || resolved.setting.config.mode !== 'keyword') return null

  const { config } = resolved.setting
  const actions: ConnectorActionMeta[] = []
  let context: string | null = null
  let fetchContext: string | null = null

  const pageUrls = extractUrls(input.text)
    .filter((url) => !isBilibiliUrl(url))
    .slice(0, 3)
  if (pageUrls.length > 0 && input.summarize) {
    try {
      input.onActionStart?.('fetch')
      takeRateLimit(`ai-web-fetch:${ownerId}`, 20, 60_000)
      const summaries: FetchedPageSummary[] = []
      for (const url of pageUrls) {
        try {
          const page = await fetchWebPage(url)
          const summarized = await input.summarize(buildPageSummaryPrompt(page))
          summaries.push({
            url: page.url,
            title: page.title,
            summary: summarized.text.trim() || page.content,
          })
        } catch {
          /* 单条抓取失败不影响其他链接 */
        }
      }
      fetchContext = renderFetchedPagesContext(summaries) || null
      if (summaries.length > 0) {
        const action: ConnectorActionMeta = { kind: 'fetch', detail: `${summaries.length} 个网页` }
        actions.push(action)
        input.onActionDone?.(action)
      }
    } catch {
      /* 限流或不可用时静默跳过 */
    }
  }

  if (shouldSearchWeb(input.text, config.keywords, config.keywordAlways)) {
    try {
      input.onActionStart?.('web_search')
      takeRateLimit(`ai-web-search:${ownerId}`, 20, 60_000)
      const results = await searchWithResolved(resolved, input.text)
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

/** 供网页抓取工具复用，避免两处正文提取实现漂移 */
export { extractPageText }
