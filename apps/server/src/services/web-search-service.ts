import {
  defaultWebSearchConfig,
  isWebSearchProvider,
  webSearchProviderInfoOf,
  type WebSearchConfig,
  type WebSearchProvider,
  type WebSearchSaveInput,
  type WebSearchSetting,
  type ConnectorSearchResult,
  type FetchedPage,
} from '@nenochat/shared'
import type { DB } from '../db'
import * as repo from '../db/repo/web-search'
import { decryptSecret, encryptSecret, maskSecret } from '../util/crypto'
import { err } from '../util/errors'
import { assertPublicUrl } from '../util/ssrf'
import { ConnectorRequestError, fetchConnectorJson } from '../connectors/http'
import { takeRateLimit } from './connector-service'

/* ------------------------------ 配置与持久化 ------------------------------ */

interface WebSearchSecret {
  apiKey?: string
}

function parseConfig(row: repo.WebSearchRow): WebSearchConfig {
  try {
    const parsed = JSON.parse(row.config || '{}') as Partial<WebSearchConfig>
    const provider = isWebSearchProvider(row.provider) ? row.provider : 'deepseek'
    return {
      provider,
      mode: parsed.mode === 'keyword' ? 'keyword' : 'tool',
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : null,
      count: Math.min(20, Math.max(1, Math.round(Number(parsed.count) || 5))),
      keywords: Array.isArray(parsed.keywords)
        ? parsed.keywords.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, 30)
        : [],
      keywordAlways: parsed.keywordAlways === true,
    }
  } catch {
    return { ...defaultWebSearchConfig('deepseek'), provider: isWebSearchProvider(row.provider) ? row.provider : 'deepseek' }
  }
}

function parseSecret(row: repo.WebSearchRow): WebSearchSecret {
  if (!row.secret_enc) return {}
  try {
    const parsed = JSON.parse(decryptSecret(row.secret_enc)) as WebSearchSecret
    return typeof parsed.apiKey === 'string' ? { apiKey: parsed.apiKey } : {}
  } catch {
    return {}
  }
}

function toPublic(row: repo.WebSearchRow): WebSearchSetting {
  const config = parseConfig(row)
  const secret = parseSecret(row)
  return {
    ownerId: row.owner_id,
    provider: config.provider,
    enabled: row.enabled === 1,
    config,
    secretMasked: secret.apiKey ? { apiKey: maskSecret(secret.apiKey) } : {},
    lastTestAt: row.last_test_at,
    lastTestOk: row.last_test_ok === null ? null : row.last_test_ok === 1,
    lastTestMessage: row.last_test_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function getWebSearchSetting(db: DB, ownerId: string): Promise<WebSearchSetting | null> {
  const row = await repo.getWebSearch(db, ownerId)
  return row ? toPublic(row) : null
}

/** 取已启用且配置完整的设置，不可用时返回 null，由调用方降级 */
export async function enabledWebSearch(db: DB, ownerId: string): Promise<WebSearchSetting | null> {
  const setting = await getWebSearchSetting(db, ownerId)
  if (!setting?.enabled) return null
  return setting
}

/** 服务端内部使用：配置 + 明文密钥，明文永远不进接口返回值 */
export interface WebSearchResolved {
  setting: WebSearchSetting
  apiKey: string
}

export async function resolveWebSearch(db: DB, ownerId: string): Promise<WebSearchResolved | null> {
  const row = await repo.getWebSearch(db, ownerId)
  if (!row || row.enabled !== 1) return null
  return { setting: toPublic(row), apiKey: parseSecret(row).apiKey ?? '' }
}

export async function saveWebSearchSetting(
  db: DB,
  ownerId: string,
  input: WebSearchSaveInput,
): Promise<WebSearchSetting> {
  if (!isWebSearchProvider(input.provider)) {
    throw err.validation('不支持的搜索服务商')
  }
  const current = await repo.getWebSearch(db, ownerId)
  const currentConfig = current ? parseConfig(current) : defaultWebSearchConfig(input.provider)
  const currentSecret = current ? parseSecret(current) : {}

  // 切换服务商时沿用调用方式、条数与触发词，端点重置为新服务商的默认值
  const sameProvider = current?.provider === input.provider
  const base = sameProvider ? currentConfig : defaultWebSearchConfig(input.provider)
  const config: WebSearchConfig = {
    provider: input.provider,
    mode: input.mode ?? base.mode,
    baseUrl: input.baseUrl === undefined ? base.baseUrl : input.baseUrl?.trim() || null,
    count: Math.min(20, Math.max(1, Math.round(input.count ?? base.count))),
    keywords: input.keywords ?? base.keywords,
    keywordAlways: input.keywordAlways ?? base.keywordAlways,
  }

  const info = webSearchProviderInfoOf(input.provider)
  const apiKey = input.apiKey?.trim() || (sameProvider ? currentSecret.apiKey || '' : '')
  if (info.requiresApiKey && !apiKey) {
    throw err.validation(`${info.label} 需要填写 API Key`)
  }
  const secretEnc = apiKey ? encryptSecret(JSON.stringify({ apiKey })) : null

  const row = await repo.upsertWebSearch(db, {
    ownerId,
    provider: input.provider,
    enabled: input.enabled ?? true,
    config: JSON.stringify(config),
    secretEnc,
  })
  return toPublic(row)
}

export async function toggleWebSearch(db: DB, ownerId: string, enabled: boolean): Promise<WebSearchSetting> {
  const current = await repo.getWebSearch(db, ownerId)
  if (!current) throw err.validation('还没有配置网络搜索')
  const secret = parseSecret(current)
  const secretEnc = secret.apiKey ? encryptSecret(JSON.stringify(secret)) : null
  const row = await repo.upsertWebSearch(db, {
    ownerId,
    provider: current.provider,
    enabled,
    config: current.config,
    secretEnc,
  })
  return toPublic(row)
}

export async function testWebSearch(db: DB, ownerId: string): Promise<{ ok: boolean; message: string }> {
  const setting = await getWebSearchSetting(db, ownerId)
  if (!setting) return { ok: false, message: '还没有配置网络搜索' }
  const resolved = await resolveWebSearch(db, ownerId)
  if (!resolved) return { ok: false, message: '网络搜索未启用' }
  takeRateLimit(`web-search-test:${ownerId}`, 6, 60_000)
  try {
    const results = await searchWithResolved(resolved, 'test', 1)
    await repo.saveWebSearchTestResult(db, ownerId, {
      ok: true,
      message: `连接成功，返回 ${results.length} 条结果`,
    })
    return { ok: true, message: `连接成功，返回 ${results.length} 条结果` }
  } catch (e) {
    const message = e instanceof Error ? e.message : '测试失败'
    await repo.saveWebSearchTestResult(db, ownerId, { ok: false, message })
    return { ok: false, message }
  }
}

/* ------------------------------ 三家搜索源 ------------------------------ */

function endpointOf(config: WebSearchConfig): string {
  const info = webSearchProviderInfoOf(config.provider)
  return (config.baseUrl?.trim() || info.defaultBaseUrl).replace(/\/+$/, '')
}

interface RawSearchItem {
  title?: unknown
  url?: unknown
  snippet?: unknown
  summary?: unknown
  content?: unknown
  site_name?: unknown
  siteName?: unknown
  engine?: unknown
  date?: unknown
  publishedDate?: unknown
  score?: unknown
}

function normalizeResults(provider: WebSearchProvider, payload: unknown): ConnectorSearchResult[] {
  if (!payload || typeof payload !== 'object') return []
  const results = (payload as { results?: unknown }).results
  if (!Array.isArray(results)) return []
  return results
    .filter((item): item is RawSearchItem => Boolean(item) && typeof item === 'object')
    .map((item) => {
      const title = typeof item.title === 'string' ? item.title.trim() : ''
      const url = typeof item.url === 'string' ? item.url.trim() : ''
      const snippet =
        typeof item.snippet === 'string'
          ? item.snippet
          : typeof item.content === 'string'
            ? item.content
            : ''
      const summary = typeof item.summary === 'string' ? item.summary : ''
      const siteName =
        typeof item.site_name === 'string'
          ? item.site_name
          : typeof item.siteName === 'string'
            ? item.siteName
            : typeof item.engine === 'string'
              ? item.engine
              : null
      const date = typeof item.date === 'string' ? item.date : typeof item.publishedDate === 'string' ? item.publishedDate : null
      const score = typeof item.score === 'number' ? item.score : null
      return { title, url, snippet, summary, siteName, date, score }
    })
    .filter((item) => item.title && item.url)
    .slice(0, 8)
}

async function searchDeepSeek(
  config: WebSearchConfig,
  apiKey: string,
  query: string,
  count: number,
): Promise<ConnectorSearchResult[]> {
  const base = endpointOf(config)
  const url = base.endsWith('/tools/search') ? base : base.endsWith('/v1') ? `${base}/tools/search` : `${base}/v1/tools/search`
  const payload = await fetchConnectorJson<unknown>(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ query: query.slice(0, 128), count, need_content: false }),
  })
  return normalizeResults('deepseek', payload)
}

async function searchTavily(
  config: WebSearchConfig,
  apiKey: string,
  query: string,
  count: number,
): Promise<ConnectorSearchResult[]> {
  const base = endpointOf(config)
  const url = /\/search\/?$/i.test(base) ? base : `${base}/search`
  const payload = await fetchConnectorJson<unknown>(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      query: query.slice(0, 128),
      max_results: count,
      search_depth: 'basic',
      include_answer: false,
    }),
  })
  return normalizeResults('tavily', payload)
}

async function searchSearxng(
  config: WebSearchConfig,
  apiKey: string,
  query: string,
  count: number,
): Promise<ConnectorSearchResult[]> {
  const base = endpointOf(config)
  const url = new URL(/\/search\/?$/i.test(base) ? base : `${base}/search`)
  url.searchParams.set('q', query.slice(0, 128))
  url.searchParams.set('format', 'json')
  url.searchParams.set('language', 'zh-CN')
  const headers: Record<string, string> = { accept: 'application/json' }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`
  const payload = await fetchConnectorJson<unknown>(url.toString(), { headers })
  return normalizeResults('searxng', payload)
}

/** 用指定设置执行一次检索；三家服务商归一化成同一种结果 */
export async function searchWithResolved(
  resolved: WebSearchResolved,
  query: string,
  count?: number,
): Promise<ConnectorSearchResult[]> {
  const { setting, apiKey } = resolved
  if (!setting.enabled) throw err.validation('网络搜索未启用')
  const { config } = setting
  if (webSearchProviderInfoOf(config.provider).requiresApiKey && !apiKey) {
    throw err.validation('该搜索服务商没有保存 API Key')
  }
  const size = Math.min(20, Math.max(1, count ?? config.count))
  if (config.provider === 'tavily') return searchTavily(config, apiKey, query, size)
  if (config.provider === 'searxng') return searchSearxng(config, apiKey, query, size)
  return searchDeepSeek(config, apiKey, query, size)
}

/** 用已保存的设置检索；未配置或停用时返回空数组，由调用方降级 */
export async function searchWeb(db: DB, ownerId: string, query: string): Promise<ConnectorSearchResult[]> {
  const resolved = await resolveWebSearch(db, ownerId)
  if (!resolved) return []
  takeRateLimit(`web-search:${ownerId}`, 30, 60_000)
  return searchWithResolved(resolved, query)
}

/* ------------------------------ 通用网页抓取 ------------------------------ */

const FETCH_TIMEOUT_MS = 15_000
const FETCH_MAX_BYTES = 4 * 1024 * 1024
const MAX_REDIRECTS = 3
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36'

async function readLimited(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let received = 0
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    received += value.byteLength
    if (received > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new ConnectorRequestError('网页内容过大')
    }
    text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
}

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, code: string) => {
    if (code.startsWith('#')) {
      const hex = code[1]?.toLowerCase() === 'x'
      const value = Number.parseInt(hex ? code.slice(2) : code.slice(1), hex ? 16 : 10)
      return Number.isFinite(value) ? String.fromCodePoint(value) : match
    }
    return HTML_ENTITIES[code.toLowerCase()] ?? match
  })
}

/** 把 HTML 抽成可读正文：去掉脚本样式与导航，块级标签换行后压缩空白 */
export function extractPageText(html: string): { title: string; content: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  const title = decodeEntities(titleMatch?.[1] ?? '').replace(/\s+/g, ' ').trim()
  let body = html
  const article = body.match(/<article[^>]*>([\s\S]*?)<\/article>/i)
  const main = body.match(/<main[^>]*>([\s\S]*?)<\/main>/i)
  if (article) body = article[1]!
  else if (main) body = main[1]!
  else body = body.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? body

  body = body
    .replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|h[1-6]|section|tr|br|pre)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
  const content = decodeEntities(body)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n')
  return { title, content }
}

/** 通用网页正文抓取，与搜索服务商解耦；逐跳做 SSRF 校验 */
export async function fetchWebPage(rawUrl: string): Promise<FetchedPage> {
  let current = await assertPublicUrl(rawUrl)
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
    try {
      const response = await fetch(current.toString(), {
        redirect: 'manual',
        headers: {
          'user-agent': UA,
          accept: 'text/html,application/xhtml+xml,text/plain,*/*',
          'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
        signal: controller.signal,
      })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location')
        if (!location) throw new ConnectorRequestError('网页跳转缺少目标地址')
        current = await assertPublicUrl(new URL(location, current).toString())
        continue
      }
      if (!response.ok) throw new ConnectorRequestError(`网页返回 ${response.status}`)
      const raw = await readLimited(response, FETCH_MAX_BYTES)
      const type = response.headers.get('content-type') ?? ''
      if (type.includes('application/json') || type.includes('text/plain')) {
        return { url: current.toString(), title: '', content: decodeEntities(raw).slice(0, 12_000) }
      }
      const { title, content } = extractPageText(raw)
      return { url: current.toString(), title, content: content.slice(0, 20_000) }
    } finally {
      clearTimeout(timer)
    }
  }
  throw new ConnectorRequestError('网页跳转次数过多')
}
