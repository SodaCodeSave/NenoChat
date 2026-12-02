import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-connector-tools-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''
let upstream: Server | null = null
let deepseek: Server | null = null
let upstreamPort = 0
let deepseekPort = 0
let conversationId = ''
let connectorId = ''

/** 上游收到的请求体：断言 tools 字段与回填的 tool 消息 */
const capturedRequests: Array<{
  messages: Array<{ role: string; content?: unknown; tool_calls?: unknown; tool_call_id?: unknown }>
  tools?: Array<{ type: string; function: { name: string } }>
}> = []

/** DeepSeek 检索服务收到的查询 */
const searchQueries: string[] = []

/** 上游按顺序回放；耗尽后回兜底文本 */
const script: Array<unknown> = []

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

async function waitForAiReply(keyword: string, timeoutMs = 5000): Promise<{ content: string } | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const page = await api<{ messages: Array<{ senderType: string; content: string }> }>(
      'GET',
      `/conversations/${conversationId}/messages?limit=50`,
    )
    const hit = page.json.messages.find((m) => m.senderType === 'ai' && m.content.includes(keyword))
    if (hit) return hit
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  return null
}

beforeAll(async () => {
  // 假上游：OpenAI 兼容的 chat/completions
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
      const body = JSON.parse(raw) as (typeof capturedRequests)[number]
      capturedRequests.push(body)
      const next = script.shift()
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify(
          next ?? {
            choices: [{ message: { content: '脚本耗尽的兜底回复' } }],
            usage: { prompt_tokens: 8, completion_tokens: 4 },
          },
        ),
      )
    })
  })
  await new Promise<void>((resolve) => {
    upstream!.listen(0, '127.0.0.1', () => {
      upstreamPort = (upstream!.address() as { port: number }).port
      resolve()
    })
  })

  // 假 DeepSeek 检索服务：只回固定结果，记录收到的 query
  deepseek = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      if (req.url?.endsWith('/tools/search')) {
        const body = JSON.parse(raw || '{}') as { query?: string }
        if (body.query) searchQueries.push(body.query)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            results: [
              {
                title: '假搜索结果标题',
                url: 'https://example.com/article',
                snippet: '假搜索摘要内容',
                site_name: '示例站',
              },
            ],
          }),
        )
        return
      }
      if (req.url?.endsWith('/tools/fetch')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ title: '假网页', content: '# 假网页正文\n这是一段正文。' }))
        return
      }
      res.writeHead(404).end()
    })
  })
  await new Promise<void>((resolve) => {
    deepseek!.listen(0, '127.0.0.1', () => {
      deepseekPort = (deepseek!.address() as { port: number }).port
      resolve()
    })
  })

  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    username: 'connector_tools_user',
    password: 'pass12345',
    displayName: '连接器工具用户',
    device: device('dev-connector-tools'),
  })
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
})

afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 200))
  await app.close()
  const { closeDb } = await import('../src/db')
  closeDb()
  await new Promise<void>((resolve) => (upstream ? upstream.close(() => resolve()) : resolve()))
  await new Promise<void>((resolve) => (deepseek ? deepseek.close(() => resolve()) : resolve()))
  rmSync(dataDir, { recursive: true, force: true })
})

describe('连接器工具模式', () => {
  it('新建连接器默认工具模式，并把检索工具注册进 tools', async () => {
    const created = await api<{ connector: { id: string; config: { mode?: string } } }>(
      'POST',
      '/connectors',
      {
        type: 'deepseek_search',
        name: 'DeepSeek 搜索',
        config: { baseUrl: `http://127.0.0.1:${deepseekPort}/v1`, count: 5 },
        secret: { apiKey: 'sk-deepseek' },
      },
    )
    expect(created.status).toBe(200)
    connectorId = created.json.connector.id
    // 没有显式传 mode 时落库为工具模式
    expect(created.json.connector.config.mode).toBe('tool')

    const before = capturedRequests.length
    const res = await api('POST', '/ai/generations', {
      conversationId,
      content: '今天过得怎么样',
      clientNonce: 'connector-tool-register',
    })
    expect(res.status).toBe(200)

    const first = capturedRequests[before]!
    const names = (first.tools ?? []).map((tool) => tool.function.name)
    expect(names).toContain('connector_web_search')
    expect(names).toContain('connector_open_webpage')
    // 工具模式下服务端不再按关键词自动注入检索资料
    expect(
      first.messages.some((m) => m.role === 'system' && String(m.content).includes('【联网检索资料】')),
    ).toBe(false)

    await waitForAiReply('脚本耗尽的兜底回复')
  })

  it('模型调用 connector_web_search 时执行检索，结果回填上游', async () => {
    script.push({
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              {
                id: 'call_search_1',
                type: 'function',
                function: {
                  name: 'connector_web_search',
                  arguments: '{"query":"DeepSeek 最新消息"}',
                },
              },
            ],
          },
        },
      ],
    })
    script.push({
      choices: [{ message: { content: '我查到了，最近确实有新消息。' } }],
      usage: { prompt_tokens: 20, completion_tokens: 10 },
    })

    const before = capturedRequests.length
    const res = await api('POST', '/ai/generations', {
      conversationId,
      content: 'DeepSeek 最近有什么新消息',
      clientNonce: 'connector-tool-call',
    })
    expect(res.status).toBe(200)

    const second = capturedRequests[before + 1]!
    const assistantTurn = second.messages.find(
      (m) => m.role === 'assistant' && Array.isArray(m.tool_calls),
    )
    expect(assistantTurn).toBeDefined()
    const toolTurn = second.messages.find((m) => m.role === 'tool')
    expect(toolTurn?.tool_call_id).toBe('call_search_1')
    expect(String(toolTurn?.content)).toContain('假搜索结果标题')
    expect(String(toolTurn?.content)).toContain('https://example.com/article')
    // 检索词原样传给了 DeepSeek
    expect(searchQueries).toContain('DeepSeek 最新消息')

    const reply = await waitForAiReply('我查到了')
    expect(reply).not.toBeNull()
  })

  it('切到关键词模式后不再注册工具，改为命中关键词时自动注入', async () => {
    const patched = await api<{ connector: { config: { mode?: string } } }>(
      'PATCH',
      `/connectors/${connectorId}`,
      { config: { mode: 'keyword' } },
    )
    expect(patched.json.connector.config.mode).toBe('keyword')

    const before = capturedRequests.length
    const res = await api('POST', '/ai/generations', {
      conversationId,
      content: '帮我搜索一下 DeepSeek 最新消息',
      clientNonce: 'connector-keyword',
    })
    expect(res.status).toBe(200)

    const first = capturedRequests[before]!
    const names = (first.tools ?? []).map((tool) => tool.function.name)
    expect(names).not.toContain('connector_web_search')
    // 关键词命中后结果直接进提示词
    const injected = first.messages.find(
      (m) => m.role === 'system' && String(m.content).includes('【联网检索资料】'),
    )
    expect(injected).toBeDefined()
    expect(String(injected!.content)).toContain('假搜索结果标题')

    await waitForAiReply('脚本耗尽的兜底回复')
  })

  it('天气连接器同样按模式注册 query_weather 工具', async () => {
    await api('POST', '/connectors', {
      type: 'heweather',
      name: '和风天气',
      config: { location: '北京', mode: 'tool' },
      secret: { apiKey: 'weather-key' },
    })

    const before = capturedRequests.length
    const res = await api('POST', '/ai/generations', {
      conversationId,
      content: '随便聊聊',
      clientNonce: 'connector-weather-tool',
    })
    expect(res.status).toBe(200)

    const names = (capturedRequests[before]!.tools ?? []).map((tool) => tool.function.name)
    expect(names).toContain('connector_query_weather')

    await waitForAiReply('脚本耗尽的兜底回复')
  })
})
