import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-provider-icon-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''
let iconServer: http.Server
let iconBaseUrl = ''

// 1×1 PNG，够让魔数校验与落盘都真正走一遍
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
)

function device(id: string) {
  return { id, name: `设备-${id}`, platform: 'win32', appVersion: '0.1.0' }
}

async function api<T = any>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  options: { token?: string; body?: unknown; raw?: boolean } = {},
): Promise<{ status: number; json: T; body: string }> {
  const res = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      'content-type': 'application/json',
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
  })
  return { status: res.statusCode, json: res.json() as T, body: res.body }
}

beforeAll(async () => {
  // 本地图标站：首页用 link 声明图标，另备一个裸 favicon.ico
  iconServer = http.createServer((request, response) => {
    if (request.url === '/') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end('<html><head><link rel="icon" href="/logo.png"></head><body>site</body></html>')
      return
    }
    if (request.url === '/logo.png' || request.url === '/favicon.ico') {
      response.writeHead(200, { 'content-type': 'image/png', 'content-length': String(PNG.length) })
      response.end(PNG)
      return
    }
    response.writeHead(404)
    response.end()
  })
  await new Promise<void>((resolve) => iconServer.listen(0, '127.0.0.1', resolve))
  const address = iconServer.address()
  if (!address || typeof address === 'string') throw new Error('图标测试服务未启动')
  iconBaseUrl = `http://127.0.0.1:${address.port}`

  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: {
      username: 'icon_user',
      password: 'pass12345',
      displayName: '图标测试',
      device: device('dev-icon'),
    },
  })
  token = reg.json.tokens.accessToken
})

afterAll(async () => {
  await app.close()
  const { closeDb } = await import('../src/db')
  closeDb()
  await new Promise<void>((resolve) => iconServer.close(() => resolve()))
  try {
    rmSync(dataDir, { recursive: true, force: true })
  } catch {
    /* 忽略 */
  }
})

describe('服务商图标', () => {
  it('创建与局部修改都能保留并清除图标地址', async () => {
    const created = await api<{ provider: { id: string; iconUrl: string | null } }>(
      'POST',
      '/ai/providers',
      {
        token,
        body: {
          name: '带图标的服务商',
          baseUrl: 'https://example.com/v1',
          model: 'gpt-4o-mini',
          iconUrl: '/files/avatars/icon.png',
        },
      },
    )
    expect(created.status).toBe(200)
    expect(created.json.provider.iconUrl).toBe('/files/avatars/icon.png')

    const changed = await api<{ provider: { iconUrl: string | null } }>(
      'PATCH',
      `/ai/providers/${created.json.provider.id}`,
      { token, body: { iconUrl: '/files/avatars/other.png' } },
    )
    expect(changed.status).toBe(200)
    expect(changed.json.provider.iconUrl).toBe('/files/avatars/other.png')

    const cleared = await api<{ provider: { iconUrl: string | null } }>(
      'PATCH',
      `/ai/providers/${created.json.provider.id}`,
      { token, body: { iconUrl: null } },
    )
    expect(cleared.status).toBe(200)
    expect(cleared.json.provider.iconUrl).toBeNull()
  })

  it('按 Base URL 抓站点图标，落附件后返回可访问的相对地址', async () => {
    const res = await api<{ url: string }>('POST', '/ai/providers/favicon', {
      token,
      body: { baseUrl: `${iconBaseUrl}/v1` },
    })
    expect(res.status).toBe(200)
    expect(res.json.url).toMatch(/^\/files\//)

    const file = await app.inject({ method: 'GET', url: res.json.url })
    expect(file.statusCode).toBe(200)
    expect(file.rawPayload.equals(PNG)).toBe(true)
  })

  it('非图片响应返回 400，不落图标', async () => {
    const res = await api('POST', '/ai/providers/favicon', {
      token,
      body: { baseUrl: 'not-a-url' },
    })
    expect(res.status).toBe(400)
  })
})
