import { testDatabaseUrl } from './helpers/pg'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-web-search-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''
let upstream: Server | null = null
let searchServer: Server | null = null
let upstreamPort = 0
let searchPort = 0

/** 记录搜索服务收到的请求，用来区分三家的调用方式 */
const received: Array<{ url: string; body: string; auth: string | undefined }> = []

function device(id: string) {
  return { id, name: `设备-${id}`, platform: 'win32', appVersion: '0.1.0' }
}

async function api<T = any>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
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
  upstream = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({ choices: [{ message: { content: '兜底回复' } }], usage: { prompt_tokens: 8, completion_tokens: 4 } }),
    )
  })
  await new Promise<void>((resolve) => upstream!.listen(0, '127.0.0.1', () => resolve()))
  upstreamPort = (upstream!.address() as { port: number }).port

  searchServer = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      received.push({
        url: req.url ?? '',
        body: raw,
        auth: typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
      })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          results: [
            { title: '结果一', url: 'https://example.com/a', content: '摘要一', engine: 'bing' },
            { title: '结果二', url: 'https://example.com/b', snippet: '摘要二' },
          ],
        }),
      )
    })
  })
  await new Promise<void>((resolve) => searchServer!.listen(0, '127.0.0.1', () => resolve()))
  searchPort = (searchServer!.address() as { port: number }).port

  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    username: 'web_search_user',
    password: 'pass12345',
    displayName: '网络搜索用户',
    device: device('dev-web-search'),
  })
  token = reg.json.tokens.accessToken
})

afterAll(async () => {
  await app.close()
  const { closeDb } = await import('../src/db')
  closeDb()
  await new Promise<void>((resolve) => (upstream ? upstream.close(() => resolve()) : resolve()))
  await new Promise<void>((resolve) => (searchServer ? searchServer.close(() => resolve()) : resolve()))
  rmSync(dataDir, { recursive: true, force: true })
})

describe('网络搜索设置', () => {
  it('首次配置默认工具模式与内置触发词，密钥只回掩码', async () => {
    const saved = await api<{ setting: any }>('PUT', '/web-search', {
      provider: 'deepseek',
      apiKey: 'sk-secret-value-1234',
      baseUrl: `http://127.0.0.1:${searchPort}/v1`,
    })
    expect(saved.status).toBe(200)
    expect(saved.json.setting.config.mode).toBe('tool')
    expect(saved.json.setting.config.count).toBe(5)
    expect(saved.json.setting.config.keywords.length).toBeGreaterThan(0)
    expect(saved.json.setting.secretMasked.apiKey).toContain('****')
    expect(saved.json.setting.secretMasked.apiKey).not.toContain('secret-value')
  })

  it('搜索按 DeepSeek 约定 POST /v1/tools/search，并归一化结果', async () => {
    const before = received.length
    const res = await api<{ results: Array<{ title: string; url: string }> }>(
      'POST',
      '/web-search/search',
      { query: '最新新闻' },
    )
    expect(res.status).toBe(200)
    expect(res.json.results.length).toBe(2)
    expect(res.json.results[0]!.title).toBe('结果一')
    const call = received[before]!
    expect(call.url).toContain('/v1/tools/search')
    expect(call.auth).toBe('Bearer sk-secret-value-1234')
    expect(JSON.parse(call.body).need_content).toBe(false)
  })

  it('切换到 Tavily 后沿用触发词，密钥换用新值', async () => {
    const saved = await api<{ setting: any }>('PUT', '/web-search', {
      provider: 'tavily',
      apiKey: 'tvly-new-key',
      baseUrl: `http://127.0.0.1:${searchPort}`,
    })
    expect(saved.status).toBe(200)
    expect(saved.json.setting.config.keywords.length).toBeGreaterThan(0)
    expect(saved.json.setting.secretMasked.apiKey).toContain('****')

    const before = received.length
    const res = await api<{ results: unknown[] }>('POST', '/web-search/search', { query: 'AI' })
    expect(res.status).toBe(200)
    const call = received[before]!
    expect(call.url).toContain('/search')
    const body = JSON.parse(call.body)
    expect(body.api_key).toBe('tvly-new-key')
    expect(body.search_depth).toBe('basic')
  })

  it('SearXNG 不需要密钥，走 GET 并请求 JSON 格式', async () => {
    const saved = await api<{ setting: any }>('PUT', '/web-search', {
      provider: 'searxng',
      baseUrl: `http://127.0.0.1:${searchPort}`,
    })
    expect(saved.status).toBe(200)
    expect(saved.json.setting.provider).toBe('searxng')

    const before = received.length
    const res = await api<{ results: unknown[] }>('POST', '/web-search/search', { query: '开源' })
    expect(res.status).toBe(200)
    const call = received[before]!
    expect(call.url).toContain('format=json')
    expect(call.body).toBe('')
  })

  it('必填密钥的服务商缺密钥时拒绝保存', async () => {
    const res = await api('PUT', '/web-search', { provider: 'tavily' })
    expect(res.status).toBe(400)
  })

  it('停用后搜索返回空结果，不报错', async () => {
    const off = await api<{ setting: any }>('POST', '/web-search/toggle', { enabled: false })
    expect(off.status).toBe(200)
    expect(off.json.setting.enabled).toBe(false)
    const res = await api<{ results: unknown[] }>('POST', '/web-search/search', { query: '任意' })
    expect(res.status).toBe(200)
    expect(res.json.results).toEqual([])
  })

  it('通用网页抓取不依赖搜索服务商配置', async () => {
    const res = await api<{ page?: { url: string; title: string; content: string } }>(
      'POST',
      '/web-search/fetch',
      { url: 'https://example.com/article' },
    )
    // 无外网环境下抓取会失败，但接口必须给出可读错误而不是 500
    expect([200, 400]).toContain(res.status)
  })
})
