import { testDatabaseUrl } from './helpers/pg'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-proflow-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let upstream: Server
let upstreamPort = 0
let token = ''
let conversationId = ''
let personaId = ''
/** 上游返回的正文，测试里可以随时改写 */
let upstreamReply = '刚听到一首很适合你的歌。你最近还好吗？'
/** 最近一次上游请求体，用来断言提示词里到底塞了什么 */
let lastUpstreamBody = ''

const silentLog = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  fatal: () => {},
  trace: () => {},
  child: () => silentLog,
  level: 'fatal',
} as never

function device(id: string) {
  return { id, name: `设备-${id}`, platform: 'win32', appVersion: '0.1.0' }
}

async function api<T = any>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  body?: unknown,
): Promise<{ status: number; json: T }> {
  const res = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  })
  return { status: res.statusCode, json: res.json() as T }
}

beforeAll(async () => {
  // 假的 OpenAI 兼容上游：固定返回一句主动搭话
  upstream = createServer((req, res) => {
    if (!req.url?.endsWith('/chat/completions')) {
      res.writeHead(404).end()
      return
    }
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      lastUpstreamBody = raw
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [{ message: { content: upstreamReply } }],
          usage: { prompt_tokens: 10, completion_tokens: 12 },
        }),
      )
    })
  })

  await new Promise<void>((resolve) => {
    upstream.listen(0, '127.0.0.1', () => {
      const address = upstream.address()
      upstreamPort = typeof address === 'object' && address ? address.port : 0
      resolve()
    })
  })

  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({
      username: 'proflow_user',
      password: 'pass12345',
      displayName: '主动消息用户',
      device: device('dev-flow'),
    }),
  })
  token = (reg.json() as { tokens: { accessToken: string } }).tokens.accessToken

  // 密钥托管在服务端，服务端才有能力离线主动发
  const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
    name: 'mock',
    baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
    model: 'mock-model',
    apiKey: 'sk-mock-key-123456',
    keyLocation: 'server',
  })
  expect(provider.status).toBe(200)

  const persona = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
    name: '小禾',
    systemPrompt: '你是朋友。',
    interests: ['独立音乐', '猫'],
    card: '你住在一间临街旧书店的楼上。',
    providerId: provider.json.provider.id,
    proactive: { enabled: true, minIdleHours: 0, maxPerDay: 1 },
  })
  personaId = persona.json.persona.id

  const list = await api<{ conversations: Array<{ id: string; aiPersonaId: string | null }> }>(
    'GET',
    '/conversations',
  )
  conversationId = list.json.conversations.find((c) => c.aiPersonaId === personaId)!.id
})

afterAll(async () => {
  await app.close()
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
  const { closeDb } = await import('../src/db')
  await closeDb()
  try {
    rmSync(dataDir, { recursive: true, force: true })
  } catch {
    /* 忽略 */
  }
})

describe('主动消息端到端', () => {
  it('试跑生成预览但不发送、不占额度，并如实说明额度和冷却', async () => {
    const { getDb, one, run } = await import('../src/db')
    const db = getDb()
    await api('POST', '/messages', { conversationId, clientNonce: 'preview-user-msg', type: 'text', content: '你好' })
    const before = await one<{ c: number }>(db, 'SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?', [conversationId])
    const preview = await api<{ reason: string; segments: string[] }>('POST', `/ai/personas/${personaId}/proactive-preview`)
    expect(preview.status).toBe(200)
    expect(preview.json.reason).toBe('ok')
    expect(preview.json.segments.join('')).toContain('歌')
    expect((await one<{ c: number }>(db, 'SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?', [conversationId]))?.c).toBe(before?.c)
    expect((await one<{ c: number }>(db, 'SELECT COUNT(*) AS c FROM ai_proactive_log WHERE conversation_id = ?', [conversationId]))?.c).toBe(0)
    const { reserveSlot } = await import('../src/services/proactive-service')
    const { localDayKey, serverTzOffsetMinutes } = await import('../src/services/proactive-rules')
    const owner = await one<{ owner_id: string }>(db, 'SELECT owner_id FROM ai_personas WHERE id = ?', [personaId])
    await reserveSlot(db, { conversationId, userId: owner!.owner_id, personaId, dayKey: localDayKey(Date.now(), serverTzOffsetMinutes()), maxPerDay: 1, now: Date.now() })
    expect((await api<{ reason: string }>('POST', `/ai/personas/${personaId}/proactive-preview`)).json.reason).toBe('quota_exhausted')
    await run(db, 'DELETE FROM ai_proactive_log WHERE conversation_id = ?', [conversationId])
    await run(db, 'DELETE FROM messages WHERE conversation_id = ? AND client_nonce = ?', [conversationId, 'preview-user-msg'])
  })

  it('扫描后生成一条 AI 消息并写入日志', async () => {
    const { getDb, all, run } = await import('../src/db')
    const { scanOnce } = await import('../src/services/proactive-service')
    const db = getDb()

    // 造一条「很久以前的用户消息」，满足空闲条件
    await api('POST', '/messages', {
      conversationId,
      clientNonce: 'proflow-user-msg',
      type: 'text',
      content: '今天有点累',
    })
    await run(db, `UPDATE messages SET created_at = ? WHERE conversation_id = ? AND client_nonce = ?`, [
      Date.now() - 12 * 3_600_000,
      conversationId,
      'proflow-user-msg',
    ])

    await scanOnce(db, silentLog)

    const log = await all<{ status: string; slot: number; message_id: string | null; reason: string | null }>(
      db,
      'SELECT status, slot, message_id, reason FROM ai_proactive_log WHERE conversation_id = ?',
      [conversationId],
    )
    expect(log).toHaveLength(1)
    expect(log[0]!.status).toBe('sent')
    expect(log[0]!.message_id).toBeTruthy()

    const messages = await api<{
      messages: Array<{ senderType: string; content: string; meta?: { ai?: { proactive?: boolean; personaId?: string } } }>
    }>('GET', `/conversations/${conversationId}/messages?limit=20`)
    const proactive = messages.json.messages.find((m) => m.meta?.ai?.proactive)
    expect(proactive).toBeTruthy()
    expect(proactive!.senderType).toBe('ai')
    expect(proactive!.content).toContain('歌')
    expect(proactive!.meta!.ai!.personaId).toBe(personaId)
  })

  it('同一轮再扫一次不会重复发（日上限 1）', async () => {
    const { getDb, one } = await import('../src/db')
    const { scanOnce } = await import('../src/services/proactive-service')
    const db = getDb()

    await scanOnce(db, silentLog)

    const log = (await one<{ c: number }>(
      db,
      'SELECT COUNT(*) AS c FROM ai_proactive_log WHERE conversation_id = ?',
      [conversationId],
    ))!
    expect(log.c).toBe(1)
  })

  it('切成跟随全局后，是否发消息由全局开关决定', async () => {
    const { getDb, one, run } = await import('../src/db')
    const { scanOnce } = await import('../src/services/proactive-service')
    const db = getDb()

    // 清掉上一轮的配额与冷却，保留角色自己的 enabled=true，验证它不再起作用
    await run(db, 'DELETE FROM ai_proactive_log')
    await run(db, 'UPDATE ai_personas SET last_proactive_at = NULL WHERE id = ?', [personaId])

    const patched = await api<{ persona: { proactiveMode: string } }>(
      'PATCH',
      `/ai/personas/${personaId}`,
      { proactiveMode: 'global' },
    )
    expect(patched.json.persona.proactiveMode).toBe('global')

    // 全局默认关着：角色自己开着也不该发
    await scanOnce(db, silentLog)
    expect(((await one<{ c: number }>(db, 'SELECT COUNT(*) AS c FROM ai_proactive_log'))!).c).toBe(0)

    await api('PATCH', '/ai/settings', {
      proactiveEnabled: true,
      minIdleHours: 0,
      maxPerDay: 1,
    })
    await scanOnce(db, silentLog)
    expect(((await one<{ c: number }>(db, 'SELECT COUNT(*) AS c FROM ai_proactive_log'))!).c).toBe(1)
  })
})

describe('RSS 素材驱动的话题', () => {
  let feedId = ''

  /** 每个用例都要把当日配额、占位与上一轮消息清干净，否则日上限与 nonce 去重都会挡住第二轮 */
  async function resetSlot(): Promise<void> {
    const { getDb, run } = await import('../src/db')
    const db = getDb()
    await run(db, 'DELETE FROM ai_proactive_log')
    // generationId 由「会话 + 当天 + 槽位」拼成，不清掉上一轮消息会被 clientNonce 去重吞掉
    await run(db, "DELETE FROM messages WHERE conversation_id = ? AND client_nonce LIKE 'proactive-%'", [
      conversationId,
    ])
    await run(db, 'UPDATE ai_personas SET last_proactive_at = NULL WHERE id = ?', [personaId])
    await api('PATCH', `/ai/personas/${personaId}`, {
      proactiveMode: 'custom',
      proactive: { enabled: true, minIdleHours: 0, maxPerDay: 1 },
    })
  }

  beforeAll(async () => {
    // 订阅源挂在连接器下面，连接器不开就既不能建源也拿不到素材
    const connector = await api<{ connector: { id: string } }>('POST', '/connectors', {
      type: 'rsshub',
      name: 'RSS 订阅',
      config: { baseUrl: 'https://rsshub.app' },
    })
    expect(connector.status).toBe(200)

    const created = await api<{ feed: { id: string } }>('POST', '/connectors/rss/feeds', {
      name: '话题来源',
      url: 'https://example.com/topics.xml',
      personaId,
    })
    feedId = created.json.feed.id
  })

  it('素材进提示词，消息正文里不出现来源标记', async () => {
    const { getDb, all } = await import('../src/db')
    const repo = await import('../src/db/repo/rss')
    const { scanOnce } = await import('../src/services/proactive-service')
    const db = getDb()

    await resetSlot()
    await repo.insertItems(db, feedId, [
      {
        guid: 'topic-1',
        title: '城市里开了一家通宵书店',
        url: 'https://example.com/books',
        summary: '据说凌晨两点还亮着灯',
        publishedAt: Date.now(),
        status: 'new',
      },
    ])

    upstreamReply = '有家书店通宵开着了，你要是还在忙，天亮前正好去坐坐？\n[[topic:1]]'
    await scanOnce(db, silentLog)

    // 素材作为话题塞进了这一轮请求
    expect(lastUpstreamBody).toContain('城市里开了一家通宵书店')
    expect(lastUpstreamBody).toContain('只挑其中一件来聊')

    const messages = await api<{
      messages: Array<{ content: string; meta?: { ai?: { proactive?: boolean } } }>
    }>('GET', `/conversations/${conversationId}/messages?limit=30`)
    const logs = await all<{ status: string; reason: string | null }>(
      db,
      'SELECT status, reason FROM ai_proactive_log',
    )
    expect(logs, `日志：${JSON.stringify(logs)}`).toHaveLength(1)
    expect(logs[0]!.status, `reason=${logs[0]!.reason}`).toBe('sent')
    const sent = messages.json.messages.filter((m) => m.meta?.ai?.proactive)
    const latest = sent.find((m) => m.content.includes('书店'))
    expect(latest, JSON.stringify(messages.json.messages.map((m) => m.content))).toBeTruthy()
    // 记账标记必须剥掉，用户看到的消息里不能有任何痕迹
    expect(latest.content).not.toContain('[[topic:')

    const items = await all<{ status: string }>(db, 'SELECT status FROM rss_items WHERE feed_id = ?', [
      feedId,
    ])
    expect(items.map((item) => item.status)).toContain('used')
  })

  it('模型回 SKIP 时这次开口作废，素材保持可用', async () => {
    const { getDb, one } = await import('../src/db')
    const repo = await import('../src/db/repo/rss')
    const { scanOnce } = await import('../src/services/proactive-service')
    const db = getDb()

    await resetSlot()
    await repo.insertItems(db, feedId, [
      {
        guid: 'topic-2',
        title: '一个不太相关的话题',
        url: 'https://example.com/meh',
        summary: '',
        publishedAt: Date.now(),
        status: 'new',
      },
    ])

    upstreamReply = 'SKIP'
    await scanOnce(db, silentLog)

    const log = (await one<{ status: string; reason: string | null }>(
      db,
      'SELECT status, reason FROM ai_proactive_log ORDER BY fired_at DESC LIMIT 1',
    ))!
    expect(log.status).toBe('skipped')
    expect(log.reason).toBe('no_topic_fit')

    const item = (await one<{ status: string }>(
      db,
      'SELECT status FROM rss_items WHERE guid = ?',
      ['topic-2'],
    ))!
    expect(item.status).toBe('new')
  })
})
