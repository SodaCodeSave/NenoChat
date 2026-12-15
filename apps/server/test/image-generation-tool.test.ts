import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-image-tool-'))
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

/** 聊天上游每次请求收到的 tools 字段 */
const chatTools: Array<Array<{ function: { name: string } }>> = []
/** 模型按顺序回放；第一段发工具调用，第二段给最终文本 */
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

async function waitForImageMessage(timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const page = await api<{ messages: Array<{ type: string }> }>(
      'GET',
      `/conversations/${conversationId}/messages?limit=50`,
    )
    if (page.json.messages.some((m) => m.type === 'image')) return true
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  return false
}

beforeAll(async () => {
  chatUpstream = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as { tools?: Array<{ function: { name: string } }> }
      chatTools.push(body.tools ?? [])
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
    username: 'image_tool_user',
    password: 'pass12345',
    displayName: '图像工具用户',
    device: device('dev-image-tool'),
  })
  token = reg.json.tokens.accessToken

  // 配好图像生成：自定义地址指向假图像上游
  const saved = await api('PATCH', '/image-generation', {
    mode: 'custom',
    enabled: true,
    baseUrl: `http://127.0.0.1:${imagePort}/v1`,
    apiKey: 'sk-image-test',
    model: 'gpt-image-2.6-sunburst',
    size: '1024x1024',
    quality: 'medium',
  })
  expect(saved.status).toBe(200)

  // 聊天服务商 + 角色：让模型走假 chat 上游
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

describe('图像生成工具接入模型调用链', () => {
  it('generate_image 注册进 tools，模型调用后图片落成对话里的 image 消息', async () => {
    // 第一段：模型发起工具调用；第二段：拿到结果后给最终文本
    script.push({
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              {
                id: 'call_draw_1',
                type: 'function',
                function: {
                  name: 'generate_image',
                  arguments: JSON.stringify({ prompt: '一只戴帽子的猫' }),
                },
              },
            ],
          },
        },
      ],
    })
    script.push({
      choices: [{ message: { content: '画好啦！' } }],
      usage: { prompt_tokens: 20, completion_tokens: 10 },
    })

    const before = chatTools.length
    const res = await api('POST', '/ai/generations', {
      conversationId,
      content: '给我画只猫',
      clientNonce: 'image-tool-e2e',
    })
    expect(res.status).toBe(200)

    const first = chatTools[before]!
    const names = (first ?? []).map((tool) => tool.function.name)
    expect(names).toContain('generate_image')

    const gotImage = await waitForImageMessage()
    expect(gotImage).toBe(true)
  }, 10000)
})
