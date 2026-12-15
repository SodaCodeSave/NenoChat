import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-image-keyword-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''
let chatUpstream: Server | null = null
let imageUpstream: Server | null = null
let chatPort = 0
let imagePort = 0
let conversationId = ''

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/wFf2P0AAAAASUVORK5CYII='

interface ChatCall {
  tools: Array<{ function: { name: string } }>
  systemText: string
}
const chatCalls: ChatCall[] = []
const script: Array<unknown> = []

async function api<T = any>(
  method: 'GET' | 'POST' | 'PATCH',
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

async function waitForImageMessage(): Promise<{ found: boolean; texts: string[] }> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const page = await api<{ messages: Array<{ type: string; content: string }> }>(
      'GET',
      `/conversations/${conversationId}/messages?limit=50`,
    )
    const found = page.json.messages.some((m) => m.type === 'image')
    if (found) return { found, texts: page.json.messages.map((m) => m.content) }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  return { found: false, texts: [] }
}

beforeAll(async () => {
  chatUpstream = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as {
        tools?: Array<{ function: { name: string } }>
        messages?: Array<{ role: string; content: unknown }>
      }
      const systemText = (body.messages ?? [])
        .filter((m) => m.role === 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
        .join('\n')
      chatCalls.push({ tools: body.tools ?? [], systemText })
      const next = script.shift() ?? {
        choices: [{ message: { content: '（兜底回复）' } }],
        usage: { prompt_tokens: 8, completion_tokens: 4 },
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(next))
    })
  })
  await new Promise<void>((resolve) => chatUpstream!.listen(0, '127.0.0.1', resolve))
  chatPort = (chatUpstream!.address() as { port: number }).port

  imageUpstream = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      if (req.url === '/v1/images/generations' && req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ created: 0, data: [{ b64_json: PNG_BASE64 }] }))
        return
      }
      res.writeHead(404).end()
    })
  })
  await new Promise<void>((resolve) => imageUpstream!.listen(0, '127.0.0.1', resolve))
  imagePort = (imageUpstream!.address() as { port: number }).port

  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    username: 'image_keyword_user',
    password: 'pass12345',
    displayName: '伪工具生图用户',
    device: device('dev-image-keyword'),
  })
  token = reg.json.tokens.accessToken

  const saved = await api('PATCH', '/image-generation', {
    mode: 'custom',
    enabled: true,
    triggerMode: 'keyword',
    keywords: ['画一张'],
    keywordAlways: false,
    baseUrl: `http://127.0.0.1:${imagePort}/v1`,
    apiKey: 'sk-image-test',
    model: 'gpt-image-2.6-sunburst',
    size: '1024x1024',
    quality: 'medium',
  })
  expect(saved.status).toBe(200)
  expect(saved.json.settings.triggerMode).toBe('keyword')
  expect(saved.json.settings.keywords).toEqual(['画一张'])

  const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
    name: '假聊天上游',
    baseUrl: `http://127.0.0.1:${chatPort}/v1`,
    model: 'test-chat-model',
    apiKey: 'sk-chat',
    keyLocation: 'server',
  })
  await api('POST', '/ai/personas', {
    name: '画图助手',
    systemPrompt: '你是朋友。',
    providerId: provider.json.provider.id,
  })
  const list = await api<{ conversations: Array<{ id: string; type: string }> }>('GET', '/conversations')
  conversationId = list.json.conversations.find((item) => item.type === 'ai')!.id
})

afterAll(async () => {
  await app?.close()
  const { closeDb } = await import('../src/db')
  closeDb()
  await new Promise<void>((resolve) => chatUpstream?.close(() => resolve()))
  await new Promise<void>((resolve) => imageUpstream?.close(() => resolve()))
  rmSync(dataDir, { recursive: true, force: true })
})

function device(id: string) {
  return { id, name: `设备-${id}`, platform: 'win32', appVersion: '0.1.0' }
}

describe('伪工具模式生图', () => {
  it('不注册 generate_image 工具，命中关键词时注入标记说明', async () => {
    script.push({
      choices: [{ message: { content: '普通聊天，不生图' } }],
      usage: { prompt_tokens: 8, completion_tokens: 4 },
    })
    const before = chatCalls.length
    const res = await api('POST', '/ai/generations', {
      conversationId,
      content: '画一张猫',
      clientNonce: 'image-keyword-block',
    })
    expect(res.status).toBe(200)
    const call = chatCalls[before]!
    expect(call.tools.map((tool) => tool.function.name)).not.toContain('generate_image')
    expect(call.systemText).toContain('【生成图片】')
    expect(call.systemText).toContain('[[image:画面描述]]')
  }, 10000)

  it('模型输出标记后生成图片消息，标记不留在正文里', async () => {
    script.push({
      choices: [{ message: { content: '好，画好了。[[image:一只坐在窗边的橘猫]]' } }],
      usage: { prompt_tokens: 20, completion_tokens: 10 },
    })
    const res = await api('POST', '/ai/generations', {
      conversationId,
      content: '画一张猫',
      clientNonce: 'image-keyword-draw',
    })
    expect(res.status).toBe(200)
    const result = await waitForImageMessage()
    expect(result.found).toBe(true)
    expect(result.texts.join('\n')).not.toContain('[[image:')
  }, 10000)

  it('未命中关键词时不注入生图说明', async () => {
    script.push({
      choices: [{ message: { content: '好的' } }],
      usage: { prompt_tokens: 8, completion_tokens: 4 },
    })
    const before = chatCalls.length
    const res = await api('POST', '/ai/generations', {
      conversationId,
      content: '今天有点累',
      clientNonce: 'image-keyword-skip',
    })
    expect(res.status).toBe(200)
    expect(chatCalls[before]!.systemText).not.toContain('【生成图片】')
  }, 10000)
})
