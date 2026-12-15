import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-image-reference-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''
let ownerId = ''
let conversationId = ''
let personaId = ''
let upstream: Server | null = null
let upstreamPort = 0

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/wFf2P0AAAAASUVORK5CYII='
const PNG_BYTES = Buffer.from(PNG_BASE64, 'base64')
const APPEARANCE = '黑长直，红色瞳孔，白色衬衫'

/** 上游收到的请求：edits 走 multipart（带二进制），generations / Gemini 走 JSON */
interface CapturedRequest {
  path: string
  body: Buffer
}

const requests: CapturedRequest[] = []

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

async function prepareToolset(appearanceEnabled: boolean, appearanceDefault: 'include' | 'exclude') {
  const saved = await api('PATCH', '/image-generation', { appearanceEnabled, appearanceDefault })
  expect(saved.status).toBe(200)
  const { getDb } = await import('../src/db')
  const { buildImageToolset } = await import('../src/services/image-gen-service')
  return buildImageToolset(getDb(), ownerId)
}

async function call(options: {
  enabled?: boolean
  includeAppearance?: boolean
  persona?: string
}): Promise<string> {
  const toolset = await prepareToolset(options.enabled ?? true, 'exclude')
  return toolset.call(
    'generate_image',
    JSON.stringify({
      prompt: '画她站在雨里的样子',
      ...(options.includeAppearance === undefined
        ? {}
        : { includeAppearance: options.includeAppearance }),
    }),
    {
      conversationId,
      ownerId,
      personaId: options.persona ?? personaId,
      generationId: `gen-reference-${requests.length}`,
      model: 'gpt-image-2.6-sunburst',
      itemIndex: 0,
      totalSegments: 1,
    },
  )
}

/** 把参考图先落成真正的附件，角色只存它的相对路径 */
async function uploadReference(): Promise<{ url: string; absolute: string }> {
  const { getDb } = await import('../src/db')
  const { saveUpload } = await import('../src/services/file-service')
  const attachment = await saveUpload(getDb(), {
    userId: ownerId,
    buffer: PNG_BYTES,
    filename: 'reference.png',
    mime: 'image/png',
    kind: 'avatar',
  })
  return {
    url: attachment.url,
    absolute: path.join(dataDir, 'files', attachment.url.replace(/^\/files\//, '')),
  }
}

beforeAll(async () => {
  upstream = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      if (req.method === 'POST' && req.url === '/v1/images/edits') {
        requests.push({ path: req.url, body })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ created: 0, data: [{ b64_json: PNG_BASE64 }] }))
        return
      }
      if (req.method === 'POST' && req.url === '/v1/images/generations') {
        requests.push({ path: req.url, body })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ created: 0, data: [{ b64_json: PNG_BASE64 }] }))
        return
      }
      if (req.method === 'POST' && req.url?.includes(':generateContent')) {
        requests.push({ path: req.url, body })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            candidates: [{ content: { parts: [{ inlineData: { data: PNG_BASE64 } }] } }],
          }),
        )
        return
      }
      res.writeHead(404).end()
    })
  })
  await new Promise<void>((resolve) => upstream!.listen(0, '127.0.0.1', resolve))
  upstreamPort = (upstream!.address() as { port: number }).port

  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    username: 'image_reference_user',
    password: 'pass12345',
    displayName: '参考图用户',
    device: device('dev-image-reference'),
  })
  if (!reg.json?.tokens) throw new Error(`注册失败: ${JSON.stringify(reg.json)}`)
  token = reg.json.tokens.accessToken
  const me = await api<{ user: { id: string } }>('GET', '/auth/me')
  ownerId = me.json.user.id

  const saved = await api('PATCH', '/image-generation', {
    mode: 'custom',
    enabled: true,
    baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
    apiKey: 'sk-image-reference-test',
    model: 'gpt-image-2.6-sunburst',
    size: '1024x1024',
    quality: 'medium',
  })
  expect(saved.status).toBe(200)

  const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
    name: '参考图测试聊天上游',
    baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
    model: 'test-chat-model',
    apiKey: 'sk-chat',
    keyLocation: 'server',
  })

  const reference = await uploadReference()
  const created = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
    name: '参考图测试角色',
    systemPrompt: '你是朋友。',
    appearance: APPEARANCE,
    referenceImageUrl: reference.url,
    providerId: provider.json.provider.id,
  })
  expect(created.status).toBe(200)
  personaId = created.json.persona.id

  const list = await api<{ conversations: Array<{ id: string; type: string }> }>('GET', '/conversations')
  conversationId = list.json.conversations.find((item) => item.type === 'ai')!.id
})

afterAll(async () => {
  await app?.close()
  const { closeDb } = await import('../src/db')
  closeDb()
  await new Promise<void>((resolve) => upstream?.close(() => resolve()))
  rmSync(dataDir, { recursive: true, force: true })
})

beforeEach(() => {
  requests.length = 0
})

describe('角色参考图', () => {
  it('保存后能通过人设接口读回', async () => {
    const res = await api<{ personas: Array<{ id: string; referenceImageUrl?: string | null }> }>(
      'GET',
      '/ai/personas',
    )
    const found = res.json.personas.find((item) => item.id === personaId)
    expect(found?.referenceImageUrl).toMatch(/^\/files\/avatars\//)
  })

  it('清空后不再回显', async () => {
    const patch = await api<{ persona: { referenceImageUrl?: string | null } }>(
      'PATCH',
      `/ai/personas/${personaId}`,
      { referenceImageUrl: null },
    )
    expect(patch.status).toBe(200)
    expect(patch.json.persona.referenceImageUrl).toBeNull()

    const { getDb } = await import('../src/db')
    const { saveUpload } = await import('../src/services/file-service')
    const attachment = await saveUpload(getDb(), {
      userId: ownerId,
      buffer: PNG_BYTES,
      filename: 'reference.png',
      mime: 'image/png',
      kind: 'avatar',
    })
    const restored = await api('PATCH', `/ai/personas/${personaId}`, {
      referenceImageUrl: attachment.url,
    })
    expect(restored.status).toBe(200)
  })
})

describe('生图带上参考图', () => {
  it('includeAppearance 为 true 时改走 images/edits 并附上原图', async () => {
    const result = await call({ includeAppearance: true })
    expect(result).toContain('已生成')
    expect(requests).toHaveLength(1)
    expect(requests[0].path).toBe('/v1/images/edits')

    const body = requests[0].body
    expect(body.includes(PNG_BYTES)).toBe(true)
    const text = body.toString('latin1')
    expect(text).toContain('name="image"')
    expect(requests[0].body.toString('utf8')).toContain(APPEARANCE)
  })

  it('includeAppearance 为 false 时仍然走纯文字生成', async () => {
    const result = await call({ includeAppearance: false })
    expect(result).toContain('已生成')
    expect(requests).toHaveLength(1)
    expect(requests[0].path).toBe('/v1/images/generations')
    expect(requests[0].body.includes(PNG_BYTES)).toBe(false)
    expect(requests[0].body.toString('utf8')).not.toContain('参考图是这个角色的外貌基准')
  })

  it('默认策略为 include 时自动带上参考图', async () => {
    const toolset = await prepareToolset(true, 'include')
    await toolset.call('generate_image', JSON.stringify({ prompt: '画她喝咖啡' }), {
      conversationId,
      ownerId,
      personaId,
      generationId: 'gen-reference-default',
      model: 'gpt-image-2.6-sunburst',
      itemIndex: 0,
      totalSegments: 1,
    })
    expect(requests).toHaveLength(1)
    expect(requests[0].path).toBe('/v1/images/edits')
  })

  it('全局开关关闭时不带参考图', async () => {
    const result = await call({ enabled: false, includeAppearance: true })
    expect(result).toContain('已生成')
    expect(requests).toHaveLength(1)
    expect(requests[0].path).toBe('/v1/images/generations')
    expect(requests[0].body.includes(PNG_BYTES)).toBe(false)
  })

  it('参考图文件丢失时退回纯文字生成，不算失败', async () => {
    const { getDb } = await import('../src/db')
    const { saveUpload } = await import('../src/services/file-service')
    const attachment = await saveUpload(getDb(), {
      userId: ownerId,
      buffer: PNG_BYTES,
      filename: 'missing.png',
      mime: 'image/png',
      kind: 'avatar',
    })
    await api('PATCH', `/ai/personas/${personaId}`, { referenceImageUrl: attachment.url })

    const absolute = path.join(dataDir, 'files', attachment.url.replace(/^\/files\//, ''))
    rmSync(absolute, { force: true })

    const result = await call({ includeAppearance: true })
    expect(result).toContain('已生成')
    expect(requests).toHaveLength(1)
    expect(requests[0].path).toBe('/v1/images/generations')
  })

  it('Gemini 预设把参考图塞进 inline_data', async () => {
    const saved = await api('PATCH', '/image-generation', {
      preset: 'gemini',
      model: 'gemini-3-pro-image',
      size: '1:1',
      appearanceEnabled: true,
      appearanceDefault: 'include',
    })
    expect(saved.status).toBe(200)
    // 恢复参考图：上一个用例的文件已被删，重新挂一张
    const { getDb } = await import('../src/db')
    const { saveUpload } = await import('../src/services/file-service')
    const attachment = await saveUpload(getDb(), {
      userId: ownerId,
      buffer: PNG_BYTES,
      filename: 'gemini.png',
      mime: 'image/png',
      kind: 'avatar',
    })
    await api('PATCH', `/ai/personas/${personaId}`, { referenceImageUrl: attachment.url })

    const { buildImageToolset } = await import('../src/services/image-gen-service')
    const toolset = await buildImageToolset(getDb(), ownerId)
    await toolset.call('generate_image', JSON.stringify({ prompt: '画她的侧脸' }), {
      conversationId,
      ownerId,
      personaId,
      generationId: 'gen-reference-gemini',
      model: 'gpt-image-2.6-sunburst',
      itemIndex: 0,
      totalSegments: 1,
    })

    expect(requests).toHaveLength(1)
    expect(requests[0].path).toContain(':generateContent')
    const payload = JSON.parse(requests[0].body.toString('utf8')) as {
      contents: Array<{ parts: Array<{ inline_data?: { data?: string } }> }>
    }
    const inline = payload.contents[0].parts.find((part) => part.inline_data)
    expect(inline?.inline_data?.data).toBe(PNG_BASE64)
  })
})
