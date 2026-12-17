import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { testDatabaseUrl } from './helpers/pg'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-bili-qr-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

const QR_KEY = 'a'.repeat(32)
const realFetch = globalThis.fetch

let app: FastifyInstance
let token = ''
/** 轮询依次回放的状态码；0 表示登录成功 */
let pollCodes: number[] = [86101, 86090]

function mockBiliFetch(): void {
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (url.includes('/x/passport-login/web/qrcode/generate')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            code: 0,
            data: { url: 'https://passport.bilibili.com/h5-app/passport/login/scan', qrcode_key: QR_KEY },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
    }
    if (url.includes('/x/passport-login/web/qrcode/poll')) {
      const code = pollCodes.shift() ?? 86101
      const headers = new Headers({ 'content-type': 'application/json' })
      if (code === 0) {
        headers.append('set-cookie', 'SESSDATA=sess%2Fvalue; Domain=.bilibili.com; Path=/; HttpOnly')
        headers.append('set-cookie', 'bili_jct=csrf-token; Path=/')
        headers.append('set-cookie', 'DedeUserID=98765; Path=/')
        headers.append('set-cookie', 'buvid3=tracking; Path=/')
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ code: 0, data: { code, message: '扫码状态', url: '', timestamp: 0 } }),
          { status: 200, headers },
        ),
      )
    }
    return realFetch(input, init)
  })
}

async function api<T = any>(
  method: string,
  url: string,
  body?: unknown,
): Promise<{ status: number; json: T }> {
  const headers: Record<string, string> = {}
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers,
    payload: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.statusCode, json: res.json() as T }
}

beforeAll(async () => {
  mockBiliFetch()
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()
  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    username: 'bili_qr_user',
    password: 'pass12345',
    displayName: '扫码用户',
    device: { id: 'dev-bili-qr', name: '测试设备', platform: 'win32', appVersion: '0.1.0' },
  })
  token = reg.json.tokens.accessToken
})

afterAll(async () => {
  vi.unstubAllGlobals()
  await app.close()
  const { closeDb } = await import('../src/db')
  closeDb()
  rmSync(dataDir, { recursive: true, force: true })
})

describe('B 站扫码登录', () => {
  it('申请二维码返回登录链接与扫码密钥', async () => {
    const res = await api<{ url: string; qrcodeKey: string; expiresAt: number }>(
      'POST',
      '/connectors/bilibili/qrcode/generate',
    )
    expect(res.status).toBe(200)
    expect(res.json.qrcodeKey).toBe(QR_KEY)
    expect(res.json.url).toContain('passport.bilibili.com')
    expect(res.json.expiresAt).toBeGreaterThan(Date.now())
  })

  it('未扫码与已扫码未确认时返回对应状态，不创建连接器', async () => {
    pollCodes = [86101]
    const wait = await api<{ status: string }>('POST', '/connectors/bilibili/qrcode/poll', {
      qrcodeKey: QR_KEY,
    })
    expect(wait.json.status).toBe('wait')

    pollCodes = [86090]
    const scanned = await api<{ status: string }>('POST', '/connectors/bilibili/qrcode/poll', {
      qrcodeKey: QR_KEY,
    })
    expect(scanned.json.status).toBe('scanned')

    const list = await api<{ connectors: Array<{ type: string }> }>('GET', '/connectors')
    expect(list.json.connectors.some((item) => item.type === 'bilibili')).toBe(false)
  })

  it('扫码成功后自动创建并启用连接器，写入登录 Cookie', async () => {
    pollCodes = [0]
    const res = await api<{
      status: string
      connector: { type: string; enabled: boolean; secretMasked: { cookie?: string } }
    }>('POST', '/connectors/bilibili/qrcode/poll', { qrcodeKey: QR_KEY })
    expect(res.status).toBe(200)
    expect(res.json.status).toBe('success')
    expect(res.json.connector.type).toBe('bilibili')
    expect(res.json.connector.enabled).toBe(true)
    expect(res.json.connector.secretMasked.cookie).toBeTruthy()

    const list = await api<{ connectors: Array<{ type: string; enabled: boolean }> }>(
      'GET',
      '/connectors',
    )
    const bili = list.json.connectors.find((item) => item.type === 'bilibili')
    expect(bili?.enabled).toBe(true)
  })

  it('扫码密钥绑定用户：密钥重复轮询时失效', async () => {
    const res = await api<{ status: number }>('POST', '/connectors/bilibili/qrcode/poll', {
      qrcodeKey: QR_KEY,
    })
    expect(res.status).toBe(400)
  })

  it('拒绝格式非法的扫码密钥', async () => {
    const res = await api('POST', '/connectors/bilibili/qrcode/poll', { qrcodeKey: 'bad-key' })
    expect(res.status).toBe(400)
  })
})
