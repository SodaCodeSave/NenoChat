import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-image-gen-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''
let imageUpstream: Server | null = null
let imagePort = 0

/** 图像上游收到的参数，用于断言 OpenAI 兼容请求体 */
const imageRequests: Array<Record<string, unknown>> = []
/** 1x1 透明 PNG */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/wFf2P0AAAAASUVORK5CYII='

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
  imageUpstream = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      if (req.url === '/v1/images/generations' && req.method === 'POST') {
        imageRequests.push(JSON.parse(raw || '{}'))
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ created: 0, data: [{ b64_json: PNG_BASE64 }] }))
        return
      }
      res.writeHead(404)
      res.end()
    })
  })
  await new Promise<void>((resolve) => imageUpstream!.listen(0, '127.0.0.1', resolve))
  const address = imageUpstream!.address() as { port: number }
  imagePort = address.port

  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()
  // 工具落库用的助手会话需要内置助手总开关打开
  const { getDb } = await import('../src/db')
  const { setAgentEnabled } = await import('../src/services/server-settings-service')
  await setAgentEnabled(getDb(), true)

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    username: 'image_user',
    password: 'pass12345',
    displayName: '图像用户',
    device: device('dev-image'),
  })
  if (!reg.json?.tokens) throw new Error(`注册失败: ${JSON.stringify(reg.json)}`)
  token = reg.json.tokens.accessToken
})

afterAll(async () => {
  await app?.close()
  const { closeDb } = await import('../src/db')
  closeDb()
  await new Promise<void>((resolve) => imageUpstream?.close(() => resolve()))
  rmSync(dataDir, { recursive: true, force: true })
})

describe('图像生成设置', () => {
  it('未配置时返回默认值和空服务商列表', async () => {
    const res = await api<{
      settings: { enabled: boolean; mode: string; model: string; size: string }
      providers: unknown[]
    }>('GET', '/image-generation')
    expect(res.status).toBe(200)
    expect(res.json.settings.enabled).toBe(false)
    expect(res.json.settings.model).toBe('gpt-image-2.6-sunburst')
    expect(res.json.settings.size).toBe('1024x1024')
    expect(Array.isArray(res.json.providers)).toBe(true)
  })

  it('自定义模式保存后密钥只回掩码，明文不出现在响应里', async () => {
    const res = await api<{ settings: { mode: string; apiKeyMasked: string; baseUrl: string; enabled: boolean } }>(
      'PATCH',
      '/image-generation',
      {
        mode: 'custom',
        enabled: true,
        baseUrl: `http://127.0.0.1:${imagePort}/v1`,
        apiKey: 'sk-super-secret-image-key-12345',
        model: 'gpt-image-2.6-flare',
        size: '1536x1024',
        quality: 'high',
      },
    )
    expect(res.status).toBe(200)
    expect(res.json.settings.mode).toBe('custom')
    expect(res.json.settings.enabled).toBe(true)
    expect(res.json.settings.apiKeyMasked).not.toBe('sk-super-secret-image-key-12345')
    expect(res.json.settings.apiKeyMasked).toContain('****')
    expect(JSON.stringify(res.json)).not.toContain('sk-super-secret-image-key-12345')
  })

  it('留空密钥沿用旧值，不误清空', async () => {
    const res = await api<{ settings: { apiKeyMasked: string; model: string } }>(
      'PATCH',
      '/image-generation',
      { model: 'gpt-image-2.6-sunburst' },
    )
    expect(res.status).toBe(200)
    expect(res.json.settings.apiKeyMasked).toContain('****')
    expect(res.json.settings.model).toBe('gpt-image-2.6-sunburst')
  })

  it('自定义模式缺 API 地址时拒绝保存', async () => {
    const res = await api('PATCH', '/image-generation', { mode: 'custom', baseUrl: '' })
    expect(res.status).toBe(400)
  })

  it('测试连接走 OpenAI 兼容路径并写回成功状态', async () => {
    const before = imageRequests.length
    const res = await api<{ settings: { lastTestOk: boolean; lastTestAt: number } }>(
      'POST',
      '/image-generation/test',
    )
    expect(res.status).toBe(200)
    expect(res.json.settings.lastTestOk).toBe(true)
    expect(res.json.settings.lastTestAt).toBeGreaterThan(0)
    expect(imageRequests.length).toBe(before + 1)
    const sent = imageRequests[imageRequests.length - 1]!
    expect(sent.model).toBe('gpt-image-2.6-sunburst')
    // 上面自定义模式保存过 1536x1024；留空密钥那次只改了模型名，尺寸沿用
    expect(sent.size).toBe('1536x1024')
    expect(sent.response_format).toBe('b64_json')
    expect(typeof sent.prompt).toBe('string')
  })

  it('工具定义与执行：generate_image 生成图片并落成 image 消息', async () => {
    const me = await api<{ user: { id: string } }>('GET', '/auth/me')
    const ownerId = me.json.user.id

    const { buildImageToolset } = await import('../src/services/image-gen-service')
    const toolset = await buildImageToolset((await import('../src/db')).getDb(), ownerId)
    expect(toolset.enabled).toBe(true)
    expect(toolset.tools.map((t) => t.function.name)).toContain('generate_image')

    const conv = await api<{ state: { conversationId: string } }>('POST', '/agent/ensure')
    const conversationId = conv.json.state.conversationId
    expect(conversationId).not.toBe('')

    const before = imageRequests.length
    const result = await toolset.call(
      'generate_image',
      JSON.stringify({ prompt: '一只戴帽子的猫' }),
      {
        conversationId,
        ownerId,
        generationId: 'gen-image-test-1',
        itemIndex: 0,
        totalSegments: 1,
      },
    )
    expect(result).toContain('已生成')
    expect(imageRequests.length).toBe(before + 1)

    const messages = await api<{
      messages: Array<{ type: string; meta?: { attachments?: Array<{ kind: string; mime: string }> } }>
    }>('GET', `/conversations/${conversationId}/messages?limit=20`)
    const imageMessage = messages.json.messages.find((m) => m.type === 'image')
    expect(imageMessage).toBeDefined()
    expect(imageMessage!.meta?.attachments?.[0]?.kind).toBe('image')
    expect(imageMessage!.meta?.attachments?.[0]?.mime).toBe('image/png')
  })
})
