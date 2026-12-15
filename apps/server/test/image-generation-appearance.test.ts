import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-image-appearance-'))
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
let imageUpstream: Server | null = null
let imagePort = 0

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/wFf2P0AAAAASUVORK5CYII='
const APPEARANCE = '银白色短发，蓝色眼睛，穿黑色风衣'

/** 图像上游每次收到的请求体，用来断言最终 prompt */
const imageRequests: Array<{ prompt?: string }> = []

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

/** 按指定外貌策略重建工具集，保证每个用例都基于最新设置 */
async function prepareToolset(appearanceEnabled: boolean, appearanceDefault: 'include' | 'exclude') {
  const saved = await api('PATCH', '/image-generation', { appearanceEnabled, appearanceDefault })
  expect(saved.status).toBe(200)
  const { getDb } = await import('../src/db')
  const { buildImageToolset } = await import('../src/services/image-gen-service')
  return buildImageToolset(getDb(), ownerId)
}

async function generate(args: Record<string, unknown>): Promise<void> {
  const toolset = await prepareToolset(true, 'exclude')
  const result = await toolset.call(
    'generate_image',
    JSON.stringify({ prompt: '画一只猫', ...args }),
    {
      conversationId,
      ownerId,
      personaId,
      generationId: `gen-appearance-${imageRequests.length}`,
      model: 'gpt-image-2.6-sunburst',
      itemIndex: 0,
      totalSegments: 1,
    },
  )
  expect(result).toContain('已生成')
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
      res.writeHead(404).end()
    })
  })
  await new Promise<void>((resolve) => imageUpstream!.listen(0, '127.0.0.1', resolve))
  imagePort = (imageUpstream!.address() as { port: number }).port

  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    username: 'image_appearance_user',
    password: 'pass12345',
    displayName: '外貌生图用户',
    device: device('dev-image-appearance'),
  })
  if (!reg.json?.tokens) throw new Error(`注册失败: ${JSON.stringify(reg.json)}`)
  token = reg.json.tokens.accessToken
  const me = await api<{ user: { id: string } }>('GET', '/auth/me')
  ownerId = me.json.user.id

  const saved = await api('PATCH', '/image-generation', {
    mode: 'custom',
    enabled: true,
    baseUrl: `http://127.0.0.1:${imagePort}/v1`,
    apiKey: 'sk-image-appearance-test',
    model: 'gpt-image-2.6-sunburst',
    size: '1024x1024',
    quality: 'medium',
  })
  expect(saved.status).toBe(200)

  const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
    name: '外貌测试聊天上游',
    baseUrl: `http://127.0.0.1:${imagePort}/v1`,
    model: 'test-chat-model',
    apiKey: 'sk-chat',
    keyLocation: 'server',
  })
  const created = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
    name: '外貌测试角色',
    systemPrompt: '你是朋友。',
    appearance: APPEARANCE,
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
  await new Promise<void>((resolve) => imageUpstream?.close(() => resolve()))
  rmSync(dataDir, { recursive: true, force: true })
})

beforeEach(() => {
  imageRequests.length = 0
})

describe('角色外貌字段', () => {
  it('通过人设接口保存后能读回', async () => {
    const res = await api<{ personas: Array<{ id: string; appearance?: string | null }> }>(
      'GET',
      '/ai/personas',
    )
    const found = res.json.personas.find((item) => item.id === personaId)
    expect(found?.appearance).toBe(APPEARANCE)
  })

  it('图像设置能保存并回显开关与默认策略', async () => {
    const res = await api<{
      settings: { appearanceEnabled: boolean; appearanceDefault: 'include' | 'exclude' }
    }>('PATCH', '/image-generation', {
      appearanceEnabled: true,
      appearanceDefault: 'include',
    })
    expect(res.status).toBe(200)
    expect(res.json.settings.appearanceEnabled).toBe(true)
    expect(res.json.settings.appearanceDefault).toBe('include')
  })
})

describe('生图工具的外貌注入', () => {
  it('开关打开时工具才暴露 includeAppearance 参数', async () => {
    const on = await prepareToolset(true, 'exclude')
    expect(on.enabled).toBe(true)
    const properties = on.tools[0].function.parameters?.properties as Record<string, unknown>
    expect(properties).toHaveProperty('includeAppearance')

    const off = await prepareToolset(false, 'exclude')
    const offProperties = off.tools[0].function.parameters?.properties as Record<string, unknown>
    expect(offProperties).not.toHaveProperty('includeAppearance')
  })

  it('模型显式传 true 时把外貌拼进 prompt，传 false 时不带', async () => {
    await generate({ includeAppearance: true })
    expect(imageRequests).toHaveLength(1)
    expect(imageRequests[0].prompt).toContain(APPEARANCE)

    await generate({ includeAppearance: false })
    expect(imageRequests).toHaveLength(2)
    expect(imageRequests[1].prompt).not.toContain(APPEARANCE)
  })

  it('模型不传时按设置里的默认策略处理', async () => {
    const excluded = await prepareToolset(true, 'exclude')
    await excluded.call(
      'generate_image',
      JSON.stringify({ prompt: '画一只猫' }),
      {
        conversationId,
        ownerId,
        personaId,
        generationId: 'gen-default-exclude',
        model: 'gpt-image-2.6-sunburst',
        itemIndex: 0,
        totalSegments: 1,
      },
    )
    expect(imageRequests[0].prompt).not.toContain(APPEARANCE)

    imageRequests.length = 0
    const included = await prepareToolset(true, 'include')
    await included.call(
      'generate_image',
      JSON.stringify({ prompt: '画一只猫' }),
      {
        conversationId,
        ownerId,
        personaId,
        generationId: 'gen-default-include',
        model: 'gpt-image-2.6-sunburst',
        itemIndex: 0,
        totalSegments: 1,
      },
    )
    expect(imageRequests[0].prompt).toContain(APPEARANCE)
  })

  it('全局开关关闭后即使模型硬传 true 也不注入', async () => {
    const off = await prepareToolset(false, 'include')
    const result = await off.call(
      'generate_image',
      JSON.stringify({ prompt: '画一只猫', includeAppearance: true }),
      {
        conversationId,
        ownerId,
        personaId,
        generationId: 'gen-appearance-off',
        model: 'gpt-image-2.6-sunburst',
        itemIndex: 0,
        totalSegments: 1,
      },
    )
    expect(result).toContain('已生成')
    expect(imageRequests).toHaveLength(1)
    expect(imageRequests[0].prompt).not.toContain(APPEARANCE)
  })

  it('没有指定人设的会话不会凭空注入外貌', async () => {
    const on = await prepareToolset(true, 'include')
    const result = await on.call(
      'generate_image',
      JSON.stringify({ prompt: '画一只猫' }),
      {
        conversationId,
        ownerId,
        generationId: 'gen-appearance-no-persona',
        model: 'gpt-image-2.6-sunburst',
        itemIndex: 0,
        totalSegments: 1,
      },
    )
    expect(result).toContain('已生成')
    expect(imageRequests).toHaveLength(1)
    expect(imageRequests[0].prompt).not.toContain(APPEARANCE)
  })
})
