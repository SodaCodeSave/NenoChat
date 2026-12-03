import { ensureTestDatabase, testDatabaseUrl } from './helpers/pg'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-suggest-'))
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

/** 每次上游调用弹出一段回复，队列空了用兜底内容 */
const upstreamQueue: string[] = []
let upstreamCalls = 0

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
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  })
  return { status: res.statusCode, json: res.json() as T }
}

beforeAll(async () => {
  // 复用外部已启动的测试 PG 时，globalSetup 不会预建库，这里兜底一次
  await ensureTestDatabase(import.meta.url)
  upstream = createServer((req, res) => {
    if (!req.url?.endsWith('/chat/completions')) {
      res.writeHead(404).end()
      return
    }
    req.resume()
    req.on('end', () => {
      upstreamCalls += 1
      const content = upstreamQueue.shift() ?? '{"suggestions":["嗯嗯","你接着说"]}'
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [{ message: { content } }],
          usage: { prompt_tokens: 20, completion_tokens: 10 },
        }),
      )
    })
  })

  await new Promise<void>((resolve) => {
    upstream.listen(0, '127.0.0.1', () => {
      upstreamPort = (upstream.address() as { port: number }).port
      resolve()
    })
  })

  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    username: 'suggest_user',
    password: 'pass12345',
    displayName: '选项用户',
    device: device('dev-suggest'),
  })
  if (!reg.json?.tokens) throw new Error(`注册失败: ${JSON.stringify(reg.json)}`)
  token = reg.json.tokens.accessToken

  const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
    name: '本地假上游',
    baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
    model: 'test-model',
    apiKey: 'sk-test',
    keyLocation: 'server',
  })

  await api('POST', '/ai/personas', {
    name: '小禾',
    systemPrompt: '你是朋友。',
    providerId: provider.json.provider.id,
  })

  const list = await api<{ conversations: Array<{ id: string; type: string }> }>('GET', '/conversations')
  conversationId = list.json.conversations.find((item) => item.type === 'ai')!.id

  // 造一点对话上下文，候选才有东西可接
  await api('POST', '/messages', {
    conversationId,
    clientNonce: 'suggest-history-1',
    type: 'text',
    content: '今天加班到很晚',
  })
})

afterAll(async () => {
  await app.close()
  const { closeDb } = await import('../src/db')
  closeDb()
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
  rmSync(dataDir, { recursive: true, force: true })
})

describe('GalGame 快捷回复', () => {
  it('设置开关可持久化', async () => {
    const patched = await api<{ settings: { galgameEnabled: boolean } }>('PATCH', '/ai/settings', {
      galgameEnabled: true,
    })
    expect(patched.json.settings.galgameEnabled).toBe(true)

    const read = await api<{ settings: { galgameEnabled: boolean } }>('GET', '/ai/settings')
    expect(read.json.settings.galgameEnabled).toBe(true)
  })

  it('关闭模式时直接返回空，不消耗上游', async () => {
    await api('PATCH', '/ai/settings', { galgameEnabled: false })
    upstreamQueue.length = 0
    const before = upstreamCalls

    const res = await api<{ suggestions: string[] }>('POST', '/ai/reply-suggestions', { conversationId })
    expect(res.status).toBe(200)
    expect(res.json.suggestions).toEqual([])
    expect(upstreamCalls).toBe(before)
  })

  it('过滤重复与近义候选，至少给出两条不同的话', async () => {
    await api('PATCH', '/ai/settings', { galgameEnabled: true })
    upstreamQueue.length = 0
    upstreamQueue.push(
      JSON.stringify({
        suggestions: ['我也这么觉得', '我也这么觉得呀', '真的吗，后来呢', '我才不信'],
      }),
    )

    const res = await api<{ suggestions: string[] }>('POST', '/ai/reply-suggestions', { conversationId })
    const suggestions = res.json.suggestions
    expect(suggestions.length).toBeGreaterThanOrEqual(2)
    expect(new Set(suggestions).size).toBe(suggestions.length)
    expect(suggestions).not.toContain('我也这么觉得呀')
    expect(suggestions).toContain('真的吗，后来呢')
  })

  it('候选不足时再要一次补足', async () => {
    upstreamQueue.length = 0
    upstreamQueue.push(JSON.stringify({ suggestions: ['嗯嗯'] }))
    upstreamQueue.push(JSON.stringify({ suggestions: ['你接着说', '先睡啦'] }))

    const res = await api<{ suggestions: string[] }>('POST', '/ai/reply-suggestions', { conversationId })
    expect(res.json.suggestions).toEqual(['嗯嗯', '你接着说', '先睡啦'])
  })

  it('模型完全给不出候选时返回空数组而不报错', async () => {
    upstreamQueue.length = 0
    upstreamQueue.push('抱歉，我无法完成。', '抱歉，我无法完成。')

    const res = await api<{ suggestions: string[] }>('POST', '/ai/reply-suggestions', { conversationId })
    expect(res.status).toBe(200)
    expect(res.json.suggestions.length).toBeLessThan(2)
  })
})
