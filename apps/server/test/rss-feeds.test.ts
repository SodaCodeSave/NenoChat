import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-rss-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''
let personaId = ''
let otherPersonaId = ''
let connectorId = ''

function device(id: string) {
  return { id, name: `设备-${id}`, platform: 'win32', appVersion: '0.1.0' }
}

async function api<T = Record<string, unknown>>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  body?: unknown,
): Promise<{ status: number; json: T }> {
  const response = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { payload: JSON.stringify(body) } : {}),
  })
  return { status: response.statusCode, json: response.json() as T }
}

async function createPersona(name: string): Promise<string> {
  const created = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
    name,
    systemPrompt: '你是朋友。',
  })
  return created.json.persona.id
}

const RSS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>示例频道</title>
    <item>
      <title>第一条</title>
      <link>https://example.com/a</link>
      <guid>guid-a</guid>
      <description><![CDATA[<p>带 <b>标签</b> 的摘要</p>]]></description>
      <pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate>
    </item>
    <item>
      <title>第二条</title>
      <link>https://example.com/b</link>
      <description>没有 guid 的条目</description>
    </item>
  </channel>
</rss>`

const ATOM_XML = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom 频道</title>
  <entry>
    <title>条目一</title>
    <id>urn:uuid:1</id>
    <link rel="self" href="https://example.com/self"/>
    <link rel="alternate" href="https://example.com/alt"/>
    <summary>摘要一</summary>
    <updated>2026-12-01T09:00:00Z</updated>
  </entry>
</feed>`

const RDF_XML = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
         xmlns="http://purl.org/rss/1.0/">
  <channel><title>RDF 频道</title></channel>
  <item>
    <title>RDF 条目</title>
    <link>https://example.com/rdf</link>
    <dc:date xmlns:dc="http://purl.org/dc/elements/1.1/">2026-11-30T08:00:00Z</dc:date>
  </item>
</rdf:RDF>`

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({
      username: 'rss_user',
      password: 'pass12345',
      displayName: 'RSS 用户',
      device: device('dev-rss'),
    }),
  })
  token = (reg.json() as { tokens: { accessToken: string } }).tokens.accessToken

  personaId = await createPersona('爱聊天的角色')
  otherPersonaId = await createPersona('另一个角色')

  // 订阅源挂在连接器下面，连接器就是这套功能的总开关
  const connector = await api<{ connector: { id: string } }>('POST', '/connectors', {
    type: 'rsshub',
    name: 'RSS 订阅',
    config: { baseUrl: 'https://rsshub.app' },
  })
  connectorId = connector.json.connector.id
})

afterAll(async () => {
  await app.close()
  const { closeDb } = await import('../src/db')
  await closeDb()
  rmSync(dataDir, { recursive: true, force: true })
})

describe('feed 解析', () => {
  it('解析 RSS 2.0，摘要剥掉 HTML 标签', async () => {
    const { parseFeedXml } = await import('../src/services/rss-service')
    const parsed = parseFeedXml(RSS_XML)
    expect(parsed.title).toBe('示例频道')
    expect(parsed.items).toHaveLength(2)
    expect(parsed.items[0]!.guid).toBe('guid-a')
    expect(parsed.items[0]!.summary).toBe('带 标签 的摘要')
    expect(parsed.items[0]!.publishedAt).toBe(Date.parse('Tue, 01 Dec 2026 10:00:00 GMT'))
  })

  it('没有 guid 时用链接兜底，保证同一条不会重复入库', async () => {
    const { parseFeedXml } = await import('../src/services/rss-service')
    const parsed = parseFeedXml(RSS_XML)
    expect(parsed.items[1]!.guid).toBe('https://example.com/b')
  })

  it('解析 Atom 并取 alternate 链接', async () => {
    const { parseFeedXml } = await import('../src/services/rss-service')
    const parsed = parseFeedXml(ATOM_XML)
    expect(parsed.title).toBe('Atom 频道')
    expect(parsed.items[0]!.url).toBe('https://example.com/alt')
    expect(parsed.items[0]!.summary).toBe('摘要一')
  })

  it('解析 RDF', async () => {
    const { parseFeedXml } = await import('../src/services/rss-service')
    const parsed = parseFeedXml(RDF_XML)
    expect(parsed.title).toBe('RDF 频道')
    expect(parsed.items[0]!.url).toBe('https://example.com/rdf')
  })

  it('不是 XML 时报错而不是静默返回空', async () => {
    const { parseFeedXml } = await import('../src/services/rss-service')
    expect(() => parseFeedXml('<html><body>404</body></html>')).toThrow()
  })

  it('关键词半角逗号、空格、中文逗号都能拆开', async () => {
    const { parseKeywords, matchKeywords } = await import('../src/services/rss-service')
    expect(parseKeywords('AI, 开源，新番 折腾')).toEqual(['ai', '开源', '新番', '折腾'])
    expect(matchKeywords('这是关于ai的新闻', ['ai'])).toBe(true)
    expect(matchKeywords('这是关于汽车的新闻', ['ai'])).toBe(false)
    expect(matchKeywords('随便什么', [])).toBe(true)
  })
})

describe('订阅源接口', () => {
  it('创建后出现在列表里，未拉取时没有待用素材', async () => {
    const created = await api<{ feed: { id: string; personaId: string; pendingCount: number; intervalMinutes: number } }>(
      'POST',
      '/connectors/rss/feeds',
      { name: '示例源', url: 'https://example.com/feed.xml', personaId },
    )
    expect(created.status).toBe(200)
    expect(created.json.feed.personaId).toBe(personaId)
    expect(created.json.feed.pendingCount).toBe(0)
    expect(created.json.feed.intervalMinutes).toBe(30)

    const list = await api<{ feeds: Array<{ id: string }> }>('GET', '/connectors/rss/feeds')
    expect(list.json.feeds.some((feed) => feed.id === created.json.feed.id)).toBe(true)
  })

  it('绑定不存在的角色会被拒绝', async () => {
    const result = await api('POST', '/connectors/rss/feeds', {
      name: '坏源',
      url: 'https://example.com/feed.xml',
      personaId: 'not-exist',
    })
    expect(result.status).toBe(400)
  })

  it('配好实例后可以只填 RSSHub 路由', async () => {
    const result = await api<{ feed: { url: string } }>('POST', '/connectors/rss/feeds', {
      name: '路由源',
      url: '/zhihu/hotlist',
      personaId,
    })
    expect(result.status).toBe(200)
    expect(result.json.feed.url).toBe('/zhihu/hotlist')
  })
})

describe('话题挑选', () => {
  let feedId = ''

  beforeAll(async () => {
    const created = await api<{ feed: { id: string } }>('POST', '/connectors/rss/feeds', {
      name: '话题源',
      url: 'https://example.com/topics.xml',
      personaId,
    })
    feedId = created.json.feed.id
  })

  it('首拉基线不参与挑选，只有新条目才会被拿去开口', async () => {
    const { getDb } = await import('../src/db')
    const repo = await import('../src/db/repo/rss')
    const { pickTopicsForPersona } = await import('../src/services/rss-service')
    const db = getDb()
    const now = Date.now()

    await repo.insertItems(db, feedId, [
      {
        guid: 'baseline-1',
        title: '历史条目',
        url: 'https://example.com/old',
        summary: '',
        publishedAt: now,
        status: 'baseline',
      },
    ])
    expect(await pickTopicsForPersona(db, personaId)).toHaveLength(0)

    await repo.insertItems(db, feedId, [
      {
        guid: 'fresh-1',
        title: '刚发布的条目',
        url: 'https://example.com/new',
        summary: '摘要',
        publishedAt: now - 60_000,
        status: 'new',
      },
    ])
    const topics = await pickTopicsForPersona(db, personaId)
    expect(topics).toHaveLength(1)
    expect(topics[0]!.title).toBe('刚发布的条目')
  })

  it('超出保鲜窗口的条目不再作为候选', async () => {
    const { getDb } = await import('../src/db')
    const repo = await import('../src/db/repo/rss')
    const { pickTopicsForPersona } = await import('../src/services/rss-service')
    const db = getDb()

    await repo.insertItems(db, feedId, [
      {
        guid: 'stale-1',
        title: '两天前的条目',
        url: 'https://example.com/stale',
        summary: '',
        publishedAt: Date.now() - 48 * 60 * 60_000,
        status: 'new',
      },
    ])
    const topics = await pickTopicsForPersona(db, personaId)
    expect(topics.some((topic) => topic.title === '两天前的条目')).toBe(false)
  })

  it('最多给三条，按发布时间倒序', async () => {
    const { getDb } = await import('../src/db')
    const repo = await import('../src/db/repo/rss')
    const { pickTopicsForPersona } = await import('../src/services/rss-service')
    const db = getDb()
    const now = Date.now()

    await repo.insertItems(
      db,
      feedId,
      [1, 2, 3, 4].map((index) => ({
        guid: `multi-${index}`,
        title: `条目 ${index}`,
        url: `https://example.com/multi-${index}`,
        summary: '',
        publishedAt: now - index * 1000,
        status: 'new' as const,
      })),
    )

    const topics = await pickTopicsForPersona(db, personaId)
    expect(topics).toHaveLength(3)
    expect(topics[0]!.title).toBe('条目 1')
    expect(topics[2]!.title).toBe('条目 3')
  })

  it('用过的条目不会再被挑出来', async () => {
    const { getDb } = await import('../src/db')
    const { markTopicUsed, pickTopicsForPersona } = await import('../src/services/rss-service')
    const db = getDb()

    const before = await pickTopicsForPersona(db, personaId)
    const target = before[0]!
    await markTopicUsed(db, target.id)

    const after = await pickTopicsForPersona(db, personaId)
    expect(after.some((topic) => topic.id === target.id)).toBe(false)
  })

  it('素材只归绑定的角色，不会串到别的角色', async () => {
    const { getDb } = await import('../src/db')
    const { pickTopicsForPersona } = await import('../src/services/rss-service')
    const db = getDb()
    expect(await pickTopicsForPersona(db, otherPersonaId)).toHaveLength(0)
  })

  it('连接器停用后既不能建源，素材供应也立刻中断；重新启用后恢复', async () => {
    const { getDb } = await import('../src/db')
    const { pickTopicsForPersona } = await import('../src/services/rss-service')
    const db = getDb()

    expect((await pickTopicsForPersona(db, personaId)).length).toBeGreaterThan(0)

    await api('POST', `/connectors/${connectorId}/toggle`, { enabled: false })
    expect(await pickTopicsForPersona(db, personaId)).toHaveLength(0)

    const rejected = await api('POST', '/connectors/rss/feeds', {
      name: '停用期间新建',
      url: 'https://example.com/off.xml',
      personaId,
    })
    expect(rejected.status).toBe(400)

    await api('POST', `/connectors/${connectorId}/toggle`, { enabled: true })
    expect((await pickTopicsForPersona(db, personaId)).length).toBeGreaterThan(0)
  })

  it('删除源之后它名下的素材不再出现', async () => {
    const { getDb } = await import('../src/db')
    const { pickTopicsForPersona } = await import('../src/services/rss-service')
    const db = getDb()

    await api('DELETE', `/connectors/rss/feeds/${feedId}`)
    expect(await pickTopicsForPersona(db, personaId)).toHaveLength(0)
  })

  it('列表里的待用条数与保鲜窗口一致', async () => {
    const created = await api<{ feed: { id: string } }>('POST', '/connectors/rss/feeds', {
      name: '计数源',
      url: 'https://example.com/count.xml',
      personaId,
    })
    const { getDb } = await import('../src/db')
    const repo = await import('../src/db/repo/rss')
    const db = getDb()
    const now = Date.now()

    await repo.insertItems(db, created.json.feed.id, [
      {
        guid: 'count-1',
        title: '新鲜',
        url: 'https://example.com/c1',
        summary: '',
        publishedAt: now,
        status: 'new',
      },
      {
        guid: 'count-2',
        title: '过期',
        url: 'https://example.com/c2',
        summary: '',
        publishedAt: now - 48 * 60 * 60_000,
        status: 'new',
      },
    ])

    const list = await api<{ feeds: Array<{ id: string; pendingCount: number }> }>(
      'GET',
      '/connectors/rss/feeds',
    )
    const feed = list.json.feeds.find((item) => item.id === created.json.feed.id)!
    expect(feed.pendingCount).toBe(1)
  })
})
