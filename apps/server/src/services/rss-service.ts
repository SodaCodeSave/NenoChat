import { createHash } from 'node:crypto'
import { Cron } from 'croner'
import { XMLParser } from 'fast-xml-parser'
import type { FastifyInstance } from 'fastify'
import {
  RSS_DEFAULTS,
  type ConnectorConfig,
  type ProactiveTopic,
  type RssFeed,
} from '@nenochat/shared'
import type { DB } from '../db'
import * as repo from '../db/repo/rss'
import * as aiRepo from '../db/repo/ai'
import { err } from '../util/errors'
import { enabledConnectorOfType } from './connector-service'

/**
 * RSS 素材池。
 *
 * 订阅内容只用来给主动消息提供话题切口，从不进聊天界面：这里拉到的东西全部躺在
 * rss_items 里，只有 proactive-service 组装提示词时才会被读出来，且只以「标题 + 摘要」
 * 的形式给模型当素材。用户永远看不到源名、链接和原文。
 */

/** 上游返回的原始条目，字段全部转成了纯文本 */
export interface ParsedFeedItem {
  guid: string
  title: string
  url: string
  summary: string
  publishedAt: number | null
}

export interface ParsedFeed {
  title: string
  items: ParsedFeedItem[]
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  trimValues: true,
  parseTagValue: false,
})

const MAX_FEED_BYTES = 4 * 1024 * 1024
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36'

export class RssRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RssRequestError'
  }
}

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

/** XML 节点可能是纯文本、数字，也可能是带 #text 的对象 */
function textOf(node: unknown): string {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (typeof node === 'object') {
    const record = node as Record<string, unknown>
    if (typeof record['#text'] === 'string') return record['#text']
    if (typeof record['#text'] === 'number') return String(record['#text'])
  }
  return ''
}

/** 摘要里通常带 HTML，喂给模型前要压成纯文本 */
export function toPlainText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

function parseDate(value: string): number | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const ts = Date.parse(trimmed)
  return Number.isFinite(ts) ? ts : null
}

/** guid → link → 标题与时间哈希，三级兜底，保证同一件事不会被反复推给模型 */
function itemGuid(raw: Record<string, unknown>, title: string, url: string, publishedAt: number | null): string {
  const guid = textOf(raw.guid).trim() || textOf(raw.id).trim()
  if (guid) return guid.slice(0, 512)
  if (url) return url.slice(0, 2048)
  return createHash('sha1')
    .update(`${title}|${publishedAt ?? 0}`)
    .digest('hex')
}

function atomLink(entry: Record<string, unknown>): string {
  const links = asArray(entry.link as unknown)
  let fallback = ''
  for (const link of links) {
    if (typeof link === 'string') {
      if (!fallback) fallback = link
      continue
    }
    const record = link as Record<string, unknown>
    const href = typeof record['@_href'] === 'string' ? record['@_href'] : ''
    if (!href) continue
    const rel = typeof record['@_rel'] === 'string' ? record['@_rel'] : ''
    if (rel === 'alternate' || rel === '') return href
    if (!fallback) fallback = href
  }
  return fallback
}

function itemSummary(raw: Record<string, unknown>): string {
  // content:encoded 通常是全文，优先它；否则用 description / summary
  const candidates = [
    raw['content:encoded'],
    raw.description,
    raw.summary,
    raw.content,
    raw['media:description'],
  ]
  for (const candidate of candidates) {
    const plain = toPlainText(textOf(candidate))
    if (plain) return plain.slice(0, RSS_DEFAULTS.summaryMaxChars)
  }
  return ''
}

/** 兼容 RSS 2.0、Atom 与 RDF 三种常见结构 */
export function parseFeedXml(xml: string): ParsedFeed {
  let doc: Record<string, unknown>
  try {
    doc = parser.parse(xml) as Record<string, unknown>
  } catch {
    throw new RssRequestError('订阅地址返回的不是合法的 XML')
  }

  const rss = doc.rss as Record<string, unknown> | undefined
  const channel = rss?.channel as Record<string, unknown> | undefined
  if (channel) {
    return {
      title: toPlainText(textOf(channel.title)),
      items: asArray(channel.item as unknown).map((node) => buildItem(node as Record<string, unknown>)),
    }
  }

  const feed = doc.feed as Record<string, unknown> | undefined
  if (feed) {
    return {
      title: toPlainText(textOf(feed.title)),
      items: asArray(feed.entry as unknown).map((node) => {
        const raw = node as Record<string, unknown>
        return buildItem(raw, atomLink(raw))
      }),
    }
  }

  const rdf = (doc['rdf:RDF'] ?? doc.RDF) as Record<string, unknown> | undefined
  if (rdf) {
    const rdfChannel = rdf.channel as Record<string, unknown> | undefined
    return {
      title: toPlainText(textOf(rdfChannel?.title)),
      items: asArray(rdf.item as unknown).map((node) => buildItem(node as Record<string, unknown>)),
    }
  }

  throw new RssRequestError('这个地址里没有找到 RSS 或 Atom 内容')
}

function buildItem(raw: Record<string, unknown>, linkOverride = ''): ParsedFeedItem {
  const title = toPlainText(textOf(raw.title)).slice(0, 300)
  const url = (
    linkOverride ||
    textOf(raw.link) ||
    textOf(raw['feedburner:origLink']) ||
    textOf(raw.guid)
  ).trim()
  const publishedAt =
    parseDate(textOf(raw.pubDate)) ??
    parseDate(textOf(raw.published)) ??
    parseDate(textOf(raw.updated)) ??
    parseDate(textOf(raw['dc:date']))
  const summary = itemSummary(raw)
  return {
    guid: itemGuid(raw, title, url, publishedAt),
    title,
    url,
    summary,
    publishedAt,
  }
}

/** 关键词命中任一即可；没配关键词则全部放行 */
export function matchKeywords(text: string, keywords: string[]): boolean {
  if (keywords.length === 0) return true
  const haystack = text.toLowerCase()
  return keywords.some((keyword) => haystack.includes(keyword))
}

export function parseKeywords(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split(/[,，\s]+/)
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0)
    .slice(0, 20)
}

/** 完整地址直接用；以 / 开头的路由拼到 RSSHub 实例后面 */
export function resolveFeedUrl(url: string, baseUrl: string | null | undefined): string {
  const trimmed = url.trim()
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  const base = (baseUrl?.trim() || '').replace(/\/+$/, '')
  if (!base) throw new RssRequestError('源地址不是完整 URL，且没有配置 RSSHub 实例地址')
  if (trimmed.startsWith('/')) return `${base}${trimmed}`
  return `${base}/${trimmed}`
}

async function fetchFeedText(
  url: string,
  headers: Record<string, string>,
): Promise<{ status: number; text: string; etag: string | null; lastModified: string | null }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20_000)
  try {
    const response = await fetch(url, { headers, signal: controller.signal, redirect: 'follow' })
    if (response.status === 304) {
      return {
        status: 304,
        text: '',
        etag: response.headers.get('etag'),
        lastModified: response.headers.get('last-modified'),
      }
    }
    if (!response.ok) {
      throw new RssRequestError(`订阅地址返回 ${response.status}`)
    }
    const declared = Number(response.headers.get('content-length') ?? '0')
    if (declared > MAX_FEED_BYTES) throw new RssRequestError('订阅内容过大')
    const text = await response.text()
    if (text.length > MAX_FEED_BYTES) throw new RssRequestError('订阅内容过大')
    return {
      status: response.status,
      text,
      etag: response.headers.get('etag'),
      lastModified: response.headers.get('last-modified'),
    }
  } catch (e) {
    if (e instanceof RssRequestError) throw e
    if (e instanceof Error && e.name === 'AbortError') {
      throw new RssRequestError('拉取订阅超时')
    }
    throw new RssRequestError('无法连接订阅地址，请检查网络或地址')
  } finally {
    clearTimeout(timer)
  }
}

function nextDueAt(feed: repo.RssFeedRow, failCount: number, at: number): number {
  const interval = Math.max(RSS_DEFAULTS.minIntervalMinutes, feed.interval_minutes)
  // 连续失败按 2 的幂退避，最多放大到 8 倍，避免对着一个坏地址猛打
  const factor = failCount > 0 ? Math.min(2 ** failCount, 8) : 1
  return at + interval * factor * 60_000
}

export interface PollResult {
  ok: boolean
  message: string
  /** 本轮新增的待用素材条数 */
  added: number
}

/** 拉一次并入库；首拉入库的条目记成 baseline，不参与话题挑选 */
export async function pollFeed(
  db: DB,
  feed: repo.RssFeedRow,
  baseUrl: string | null,
): Promise<PollResult> {
  const at = Date.now()
  let url: string
  try {
    url = resolveFeedUrl(feed.url, baseUrl)
  } catch (e) {
    const message = e instanceof Error ? e.message : '源地址无效'
    await repo.savePollResult(db, feed.id, {
      ok: false,
      message,
      nextDueAt: nextDueAt(feed, feed.fail_count + 1, at),
      failCount: feed.fail_count + 1,
    })
    return { ok: false, message, added: 0 }
  }

  const headers: Record<string, string> = {
    'user-agent': USER_AGENT,
    accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
  }
  if (feed.etag) headers['if-none-match'] = feed.etag
  if (feed.last_modified) headers['if-modified-since'] = feed.last_modified

  try {
    const response = await fetchFeedText(url, headers)

    if (response.status === 304) {
      await repo.savePollResult(db, feed.id, {
        ok: true,
        message: '没有更新',
        etag: response.etag,
        lastModified: response.lastModified,
        nextDueAt: nextDueAt(feed, 0, at),
        seededAt: feed.seeded_at ?? at,
        failCount: 0,
      })
      return { ok: true, message: '没有更新', added: 0 }
    }

    const parsed = parseFeedXml(response.text)
    const keywords = parseKeywords(feed.keywords)
    // 首拉只当基线：已有的历史条目不该被当成「刚刚发生的事」拿去开口
    const seeding = feed.seeded_at === null
    const candidates = parsed.items.filter((item) => matchKeywords(`${item.title} ${item.summary}`, keywords))
    const added = await repo.insertItems(
      db,
      feed.id,
      candidates.map((item) => ({
        guid: item.guid,
        title: item.title,
        url: item.url,
        summary: item.summary,
        publishedAt: item.publishedAt,
        status: seeding ? ('baseline' as const) : ('new' as const),
      })),
    )

    const message = seeding
      ? `首次拉取成功，已记录 ${parsed.items.length} 条基线`
      : added > 0
        ? `新增 ${added} 条素材`
        : '没有新内容'
    await repo.savePollResult(db, feed.id, {
      ok: true,
      message,
      etag: response.etag,
      lastModified: response.lastModified,
      nextDueAt: nextDueAt(feed, 0, at),
      seededAt: feed.seeded_at ?? at,
      failCount: 0,
    })
    return { ok: true, message, added: seeding ? 0 : added }
  } catch (e) {
    const message = e instanceof Error ? e.message : '拉取失败'
    await repo.savePollResult(db, feed.id, {
      ok: false,
      message,
      nextDueAt: nextDueAt(feed, feed.fail_count + 1, at),
      failCount: feed.fail_count + 1,
    })
    return { ok: false, message, added: 0 }
  }
}

/** 扫一轮到期的源；返回本轮处理的源数，方便测试断言 */
export async function pollDueFeeds(db: DB): Promise<number> {
  const feeds = await repo.listDueFeeds(db, Date.now(), RSS_DEFAULTS.maxFeedsPerScan)
  if (feeds.length === 0) return 0

  for (const feed of feeds) {
    const connector = await enabledConnectorOfType(db, feed.owner_id, 'rsshub')
    const config = connector ? (JSON.parse(connector.config || '{}') as ConnectorConfig) : null
    try {
      await pollFeed(db, feed, config?.baseUrl ?? null)
    } catch {
      /* 单个源失败不影响其他源 */
    }
  }
  return feeds.length
}

/** 给某个角色挑本轮可用的素材；不足三条就少给几条 */
export async function pickTopicsForPersona(
  db: DB,
  personaId: string,
  at = Date.now(),
): Promise<ProactiveTopic[]> {
  const freshSince = at - RSS_DEFAULTS.topicFreshHours * 60 * 60_000
  const rows = await repo.pickTopicItems(db, personaId, freshSince, RSS_DEFAULTS.topicCandidates)
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    summary: row.summary,
    publishedAt: row.published_at,
  }))
}

export async function markTopicUsed(db: DB, itemId: string): Promise<void> {
  await repo.markItemUsed(db, itemId)
}

/** 清理超出保鲜窗口的素材；定时任务里顺手调用 */
export async function expireStaleItems(db: DB, at = Date.now()): Promise<void> {
  await repo.expireItems(
    db,
    at - RSS_DEFAULTS.topicFreshHours * 60 * 60_000,
    at - RSS_DEFAULTS.itemRetentionHours * 60 * 60_000,
  )
}

/* ------------------------------ 客户端视图 ------------------------------ */

export function toPublicFeed(row: repo.RssFeedListRow): RssFeed {
  return {
    id: row.id,
    ownerId: row.owner_id,
    personaId: row.persona_id,
    name: row.name,
    url: row.url,
    enabled: row.enabled === 1,
    intervalMinutes: row.interval_minutes,
    keywords: parseKeywords(row.keywords),
    seededAt: row.seeded_at,
    lastPollAt: row.last_poll_at,
    lastPollOk: row.last_poll_ok === null ? null : row.last_poll_ok === 1,
    lastPollMessage: row.last_poll_message,
    pendingCount: row.pending_count ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/* ------------------------------ 增删改查 ------------------------------ */

export interface FeedCreatePayload {
  name: string
  url: string
  personaId: string
  enabled?: boolean
  intervalMinutes?: number
  keywords?: string | null
}

export type FeedPatchPayload = Partial<FeedCreatePayload>

function clampInterval(value: number | undefined): number {
  const target = value ?? RSS_DEFAULTS.intervalMinutes
  return Math.min(1440, Math.max(RSS_DEFAULTS.minIntervalMinutes, Math.round(target)))
}

function normalizeKeywords(raw: string | null | undefined): string | null {
  const list = parseKeywords(raw)
  return list.length > 0 ? list.join(',') : null
}

async function assertPersonaOwned(db: DB, ownerId: string, personaId: string): Promise<void> {
  const persona = await aiRepo.findPersona(db, personaId)
  if (!persona || persona.owner_id !== ownerId) throw err.validation('角色不存在或不属于你')
}

/** RSS 连接器是整套功能的总开关：它没启用，源建了也不会抓、不会拿去开口 */
async function assertRssReady(db: DB, ownerId: string, url: string): Promise<void> {
  const connector = await enabledConnectorOfType(db, ownerId, 'rsshub')
  if (!connector) throw err.validation('请先添加并启用 RSS 订阅连接器')
  if (/^https?:\/\//i.test(url.trim())) return
  const config = JSON.parse(connector.config || '{}') as ConnectorConfig
  // 相对路由要先能拼出完整地址，否则等轮询时才报错，用户不知道错在哪
  resolveFeedUrl(url, config.baseUrl ?? null)
}

export async function listOwnedFeeds(db: DB, ownerId: string): Promise<RssFeed[]> {
  const freshSince = Date.now() - RSS_DEFAULTS.topicFreshHours * 60 * 60_000
  const rows = await repo.listFeeds(db, ownerId, freshSince)
  return rows.map(toPublicFeed)
}

export async function createOwnedFeed(
  db: DB,
  ownerId: string,
  input: FeedCreatePayload,
): Promise<RssFeed> {
  const total = await repo.countFeeds(db, ownerId)
  if (total >= RSS_DEFAULTS.maxFeedsPerOwner) {
    throw err.validation(`最多只能添加 ${RSS_DEFAULTS.maxFeedsPerOwner} 个订阅源`)
  }
  await assertPersonaOwned(db, ownerId, input.personaId)
  await assertRssReady(db, ownerId, input.url)

  const row = await repo.createFeed(db, {
    ownerId,
    personaId: input.personaId,
    name: input.name.trim(),
    url: input.url.trim(),
    enabled: input.enabled ?? true,
    intervalMinutes: clampInterval(input.intervalMinutes),
    keywords: normalizeKeywords(input.keywords),
  })
  return toPublicFeed({ ...row, pending_count: 0 })
}

export async function updateOwnedFeed(
  db: DB,
  ownerId: string,
  id: string,
  input: FeedPatchPayload,
): Promise<RssFeed> {
  const current = await findOwnedFeed(db, ownerId, id)
  if (input.personaId) await assertPersonaOwned(db, ownerId, input.personaId)
  if (input.url) await assertRssReady(db, ownerId, input.url)

  const row = await repo.updateFeed(db, id, {
    name: input.name?.trim(),
    url: input.url?.trim(),
    personaId: input.personaId,
    enabled: input.enabled,
    intervalMinutes: input.intervalMinutes === undefined ? undefined : clampInterval(input.intervalMinutes),
    keywords: input.keywords === undefined ? undefined : normalizeKeywords(input.keywords),
  })
  return toPublicFeed({
    ...row,
    pending_count: current.pending_count ?? 0,
  })
}

export async function findOwnedFeed(
  db: DB,
  ownerId: string,
  id: string,
): Promise<repo.RssFeedListRow> {
  const row = await repo.findFeed(db, id)
  if (!row || row.owner_id !== ownerId) throw err.notFound('订阅源不存在')
  const freshSince = Date.now() - RSS_DEFAULTS.topicFreshHours * 60 * 60_000
  return { ...row, pending_count: await repo.countPendingItems(db, id, freshSince) }
}

export async function deleteOwnedFeed(db: DB, ownerId: string, id: string): Promise<void> {
  await findOwnedFeed(db, ownerId, id)
  await repo.softDeleteFeed(db, id)
}

/** 手动拉一次：设置页的「立即拉取」和首次试跑都走这里 */
export async function pollOwnedFeed(db: DB, ownerId: string, id: string): Promise<RssFeed> {
  const feed = await findOwnedFeed(db, ownerId, id)
  const connector = await enabledConnectorOfType(db, ownerId, 'rsshub')
  const config = connector ? (JSON.parse(connector.config || '{}') as ConnectorConfig) : null
  await pollFeed(db, feed, config?.baseUrl ?? null)
  return toPublicFeed(await findOwnedFeed(db, ownerId, id))
}

/**
 * 轮询调度：一个全局 cron 扫所有到期源。
 * 不用每源一个定时器——源多了会堆一堆 job，进程重启还得全部重建。
 */
export function startRssScheduler(app: FastifyInstance, db: DB): () => void {
  if (process.env.NODE_ENV === 'test') return () => {}

  const job = new Cron(RSS_DEFAULTS.pollIntervalCron, { protect: true }, () => {
    void (async () => {
      try {
        await expireStaleItems(db)
        await pollDueFeeds(db)
      } catch (e) {
        app.log.error({ err: e }, 'RSS 素材轮询失败')
      }
    })()
  })

  return () => job.stop()
}
