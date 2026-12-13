import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-image-presets-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/wFf2P0AAAAASUVORK5CYII='
const PNG_BUFFER = Buffer.from(PNG_BASE64, 'base64')

interface RecordedRequest {
  method: string
  url: string
  headers: Record<string, string | string[] | undefined>
  body: string
}

const requests: RecordedRequest[] = []

let app: FastifyInstance
let token = ''
let upstream: Server | null = null
let port = 0

function json(res: any, payload: unknown, status = 200): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(payload))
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

async function configure(patch: Record<string, unknown>): Promise<void> {
  const res = await api('PATCH', '/image-generation', { mode: 'custom', enabled: true, ...patch })
  expect(res.status).toBe(200)
}

async function testConnection(): Promise<{ lastTestOk: boolean; lastTestMessage: string | null }> {
  const res = await api<{ settings: { lastTestOk: boolean; lastTestMessage: string | null } }>(
    'POST',
    '/image-generation/test',
  )
  expect(res.status).toBe(200)
  return res.json.settings
}

function last(): RecordedRequest {
  return requests[requests.length - 1]!
}

function jsonBody(request: RecordedRequest): Record<string, any> {
  return JSON.parse(request.body || '{}')
}

beforeAll(async () => {
  upstream = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      requests.push({
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: raw,
      })
      const url = req.url ?? ''

      if (url.startsWith('/gemini/') && url.includes(':generateContent')) {
        json(res, {
          candidates: [
            { content: { parts: [{ text: '好的' }, { inlineData: { data: PNG_BASE64, mimeType: 'image/png' } }] } },
          ],
        })
        return
      }
      if (url.startsWith('/azure/') && url.includes('/images/generations')) {
        json(res, { created: 0, data: [{ b64_json: PNG_BASE64 }] })
        return
      }
      if (url.startsWith('/hunyuan/image.png')) {
        res.writeHead(200, { 'content-type': 'image/png' })
        res.end(PNG_BUFFER)
        return
      }
      if (url.startsWith('/hunyuan/') && url.includes('v3-generation')) {
        json(res, { id: 'img-1', created: 0, data: [{ url: `http://127.0.0.1:${port}/hunyuan/image.png` }] })
        return
      }
      if (url.startsWith('/stability/') && url.includes('/stable-image/generate/')) {
        json(res, { image: PNG_BASE64, seed: 1, finish_reason: 'SUCCESS' })
        return
      }
      if (url.includes('/images/generations')) {
        json(res, { created: 0, data: [{ b64_json: PNG_BASE64 }] })
        return
      }
      json(res, { error: 'not found' }, 404)
    })
  })
  await new Promise<void>((resolve) => upstream!.listen(0, '127.0.0.1', resolve))
  port = (upstream!.address() as { port: number }).port

  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    username: 'preset_user',
    password: 'pass12345',
    displayName: '预设用户',
    device: { id: 'dev-preset', name: '设备', platform: 'win32', appVersion: '0.1.0' },
  })
  if (!reg.json?.tokens) throw new Error(`注册失败: ${JSON.stringify(reg.json)}`)
  token = reg.json.tokens.accessToken
})

afterAll(async () => {
  await app?.close()
  const { closeDb } = await import('../src/db')
  closeDb()
  await new Promise<void>((resolve) => upstream?.close(() => resolve()))
  rmSync(dataDir, { recursive: true, force: true })
})

describe('图像生成协议预设', () => {
  it('预设随设置保存并回读，非法预设被拒绝', async () => {
    await configure({
      preset: 'gemini',
      baseUrl: `http://127.0.0.1:${port}/gemini`,
      apiKey: 'gemini-key',
      model: 'gemini-nano-banana-3',
      size: '3:4',
    })
    const res = await api<{ settings: { preset: string; size: string } }>('GET', '/image-generation')
    expect(res.json.settings.preset).toBe('gemini')
    expect(res.json.settings.size).toBe('3:4')

    const bad = await api('PATCH', '/image-generation', { preset: 'unknown-provider' })
    expect(bad.status).toBe(400)
  })

  it('Gemini Nano Banana 走 generateContent，比例走 imageConfig，图片从 inlineData 解析', async () => {
    await configure({
      preset: 'gemini',
      baseUrl: `http://127.0.0.1:${port}/gemini/v1beta`,
      apiKey: 'gemini-key',
      model: 'gemini-nano-banana-3',
      size: '3:4',
    })
    const result = await testConnection()
    expect(result.lastTestOk).toBe(true)

    const request = last()
    expect(request.url).toContain('/models/gemini-nano-banana-3:generateContent')
    expect(request.headers['x-goog-api-key']).toBe('gemini-key')
    const body = jsonBody(request)
    expect(body.contents[0].parts[0].text).toContain('red circle')
    expect(body.generationConfig.responseModalities).toEqual(['IMAGE'])
    expect(body.generationConfig.imageConfig.aspectRatio).toBe('3:4')
  })

  it('Azure 用部署路径与 api-key 头，请求体不带 model', async () => {
    await configure({
      preset: 'azure',
      baseUrl: `http://127.0.0.1:${port}/azure`,
      apiKey: 'azure-key',
      model: 'my-image-deployment',
      size: '1024x1024',
      quality: 'high',
    })
    const result = await testConnection()
    expect(result.lastTestOk).toBe(true)

    const request = last()
    expect(request.url).toContain('/openai/deployments/my-image-deployment/images/generations')
    expect(request.url).toContain('api-version=')
    expect(request.headers['api-key']).toBe('azure-key')
    expect(request.headers.authorization).toBeUndefined()
    const body = jsonBody(request)
    expect(body.model).toBeUndefined()
    expect(body.quality).toBe('high')
  })

  it('火山方舟用分辨率档位且不发送 quality', async () => {
    await configure({
      preset: 'volcengine-ark',
      baseUrl: `http://127.0.0.1:${port}/ark/api/v3`,
      apiKey: 'ark-key',
      model: 'doubao-seedream-5-0-flash-260915',
      size: '2K',
    })
    const result = await testConnection()
    expect(result.lastTestOk).toBe(true)

    const request = last()
    expect(request.url).toContain('/images/generations')
    expect(request.headers.authorization).toBe('Bearer ark-key')
    const body = jsonBody(request)
    expect(body.model).toBe('doubao-seedream-5-0-flash-260915')
    expect(body.size).toBe('2K')
    expect(body.quality).toBeUndefined()
  })

  it('通义万相走 compatible-mode 路径', async () => {
    await configure({
      preset: 'dashscope',
      baseUrl: `http://127.0.0.1:${port}/dashscope/compatible-mode/v1`,
      apiKey: 'dash-key',
      model: 'qwen-image-3.0',
      size: '1024x1024',
    })
    const result = await testConnection()
    expect(result.lastTestOk).toBe(true)

    const request = last()
    expect(request.url).toContain('/compatible-mode/v1/images/generations')
    expect(jsonBody(request).model).toBe('qwen-image-3.0')
  })

  it('腾讯混元只发模型/提示词/尺寸，并把返回的临时链接下载下来', async () => {
    await configure({
      preset: 'hunyuan',
      baseUrl: `http://127.0.0.1:${port}/hunyuan/v1`,
      apiKey: 'hunyuan-key',
      model: 'hy-image-v3',
      size: '1024x1024',
    })
    const result = await testConnection()
    expect(result.lastTestOk).toBe(true)

    const create = requests[requests.length - 2]!
    const download = last()
    expect(create.url).toContain('/wand/hunyuan-image/v3-generation')
    expect(jsonBody(create)).toEqual({
      model: 'hy-image-v3',
      prompt: expect.any(String),
      size: '1024x1024',
    })
    expect(download.url).toContain('/hunyuan/image.png')
  })

  it('Stability 用 multipart 提交比例，并解析 JSON 内联图片', async () => {
    await configure({
      preset: 'stability',
      baseUrl: `http://127.0.0.1:${port}/stability`,
      apiKey: 'stability-key',
      model: 'core',
      size: '16:9',
    })
    const result = await testConnection()
    expect(result.lastTestOk).toBe(true)

    const request = last()
    expect(request.url).toContain('/v2beta/stable-image/generate/core')
    expect(request.headers.authorization).toBe('Bearer stability-key')
    expect(request.headers.accept).toBe('application/json')
    expect(request.body).toContain('name="aspect_ratio"')
    expect(request.body).toContain('16:9')
  })
})
