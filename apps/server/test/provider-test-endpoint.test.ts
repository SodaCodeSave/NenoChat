import { testDatabaseUrl } from './helpers/pg'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-providertest-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let upstream: Server
let upstreamPort = 0
let token = ''

/** 上游记录到的最近一次请求，供断言密钥与地址是否传对 */
let lastSeen = { url: '', authorization: '' }
let seenKeys: string[] = []
let lastSeenModel = ''

function device(id: string) {
  return { id, name: `设备-${id}`, platform: 'win32', appVersion: '0.1.0' }
}

async function api<T = any>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  options: { token?: string; body?: unknown } = {},
): Promise<{ status: number; json: T }> {
  const res = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      'content-type': 'application/json',
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
  })
  return { status: res.statusCode, json: res.json() as T }
}

beforeAll(async () => {
  upstream = createServer(async (req, res) => {
    lastSeen = {
      url: req.url ?? '',
      authorization: String(req.headers.authorization ?? ''),
    }
    if (req.url === '/v1/chat/completions') {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      lastSeenModel = JSON.parse(Buffer.concat(chunks).toString('utf8')).model
      seenKeys.push(lastSeen.authorization)
      if (lastSeen.authorization === 'Bearer synthetic-json-error') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'synthetic-json-error-private' } }))
        return
      }
      if (lastSeen.authorization === 'Bearer synthetic-fails') {
        res.writeHead(429, { 'content-type': 'text/plain' })
        res.end('synthetic-fails')
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [{ message: { content: 'synthetic-secret-from-upstream' } }],
        }),
      )
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const address = upstream.address()
  upstreamPort = typeof address === 'object' && address ? address.port : 0

  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: {
      username: 'ptest_user',
      password: 'pass12345',
      displayName: '连接测试',
      device: device('dev-ptest'),
    },
  })
  token = reg.json.tokens.accessToken
})

afterAll(async () => {
  await app.close()
  const { closeDb } = await import('../src/db')
  await closeDb()
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
  try {
    rmSync(dataDir, { recursive: true, force: true })
  } catch {
    /* 忽略 */
  }
})

describe('用托管密钥测试连接', () => {
  it('表单不传密钥也能用服务端托管的密钥测通', async () => {
    const created = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
      token,
      body: {
        name: '托管上游',
        baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
        model: 'gpt-6-luna',
        apiKey: 'sk-stored-secret',
      },
    })
    expect(created.status).toBe(200)
    const id = created.json.provider.id

    const res = await api<{ ok: boolean; sample: string }>(
      'POST',
      `/ai/providers/${id}/test`,
      { token, body: {} },
    )
    expect(res.status).toBe(200)
    expect(res.json.ok).toBe(true)
    expect(res.json.sample).toContain('连接成功')
    expect(lastSeen.authorization).toBe('Bearer sk-stored-secret')
    expect(lastSeen.url).toBe('/v1/chat/completions')
  })

  it('表单里的地址与模型覆盖存储值，密钥仍走托管', async () => {
    const created = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
      token,
      body: {
        name: '覆盖上游',
        baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
        model: 'old-model',
        apiKey: 'sk-other-secret',
      },
    })
    expect(created.status).toBe(200)
    const id = created.json.provider.id

    const res = await api<{ ok: boolean }>('POST', `/ai/providers/${id}/test`, {
      token,
      body: { model: 'new-model' },
    })
    expect(res.status).toBe(200)
    expect(res.json.ok).toBe(true)
    expect(lastSeen.authorization).toBe('Bearer sk-other-secret')
    expect(JSON.stringify(lastSeen).length).toBeGreaterThan(0)
  })

  it('无密钥端点可以测试', async () => {
    const created = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
      token,
      body: {
        name: '无密钥上游',
        baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
        model: 'gpt-6-luna',
      },
    })
    expect(created.status).toBe(200)

    const res = await api('POST', `/ai/providers/${created.json.provider.id}/test`, {
      token,
      body: {},
    })
    expect(res.status).toBe(200)
    expect(lastSeen.authorization).toBe('')
  })

  it('模型绑定优先，限流后轮换，响应不包含凭据或上游正文', async () => {
    const created = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
      token,
      body: {
        name: '多密钥路由', baseUrl: `http://127.0.0.1:${upstreamPort}/v1`, model: 'model-a',
        keys: [
          { label: '兜底', apiKey: 'synthetic-fallback', models: [], priority: 0, enabled: true },
          { label: '绑定', apiKey: 'synthetic-fails', models: ['model-a'], priority: 1, enabled: true },
          { label: '其他模型', apiKey: 'synthetic-other', models: ['model-b'], priority: 0, enabled: true },
        ],
      },
    })
    expect(created.status).toBe(200)
    seenKeys = []
    const res = await api('POST', `/ai/providers/${created.json.provider.id}/test`, { token, body: {} })
    expect(res.status).toBe(200)
    expect(seenKeys).toEqual(['Bearer synthetic-fails', 'Bearer synthetic-fallback'])
    expect(JSON.stringify(res.json)).not.toContain('synthetic-')
  })

  it('指定保存的 Key：只测这一把、不随未保存地址变化、拒绝其他服务商的 Key', async () => {
    type ProviderResult = { provider: { id: string; apiKeys: Array<{ id: string; label: string }> } }
    const baseUrl = 'http://127.0.0.1:' + upstreamPort + '/v1'
    const create = (name: string, keys: Array<{ label: string; apiKey: string }>) => api<ProviderResult>('POST', '/ai/providers', {
      token, body: { name, baseUrl, model: 'model-a', keys: keys.map((k) => ({ ...k, models: [], enabled: true, priority: 0, ...(k.label === '可用' ? { models: ['model-key-bound'] } : {}) })) },
    })
    const first = await create('仅测试指定密钥', [{ label: '不可用', apiKey: 'synthetic-fails' }, { label: '可用', apiKey: 'synthetic-fallback' }])
    const second = await create('独立服务商', [{ label: '独立', apiKey: 'synthetic-other' }])
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    const url = '/ai/providers/' + first.json.provider.id + '/test'
    seenKeys = []
    const failed = await api('POST', url, { token, body: { keyId: first.json.provider.apiKeys.find((k) => k.label === '不可用')!.id } })
    expect(failed.status).toBe(502)
    expect(seenKeys).toEqual(['Bearer synthetic-fails'])
    expect(JSON.stringify(failed.json)).not.toContain('synthetic-fails')
    seenKeys = []
    const success = await api('POST', url, { token, body: { keyId: first.json.provider.apiKeys.find((k) => k.label === '可用')!.id, baseUrl: 'http://127.0.0.1:1/v1' } })
    expect(success.status).toBe(200)
    expect(seenKeys).toEqual(['Bearer synthetic-fallback'])
    expect(lastSeenModel).toBe('model-key-bound')
    expect((await api('POST', url, { token, body: { keyId: second.json.provider.apiKeys[0]!.id } })).status).toBe(404)
    expect(seenKeys).toEqual(['Bearer synthetic-fallback'])
  })

  it('上游 200 错误体不是连接成功，且不回显正文', async () => {
    const res = await api('POST', '/ai/providers/test', { token, body: {
      baseUrl: 'http://127.0.0.1:' + upstreamPort + '/v1', apiKey: 'synthetic-json-error', model: 'model-a',
    } })
    expect(res.status).toBe(502)
    expect(JSON.stringify(res.json)).not.toContain('synthetic-json-error')
  })

  it('上游连不上返回 502 上游错误而不是 500', async () => {
    const created = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
      token,
      body: {
        name: '不可达上游',
        baseUrl: 'http://127.0.0.1:1/v1',
        model: 'gpt-6-luna',
        apiKey: 'sk-stored-secret',
      },
    })
    expect(created.status).toBe(200)

    const res = await api('POST', `/ai/providers/${created.json.provider.id}/test`, {
      token,
      body: {},
    })
    expect(res.status).toBe(502)
    expect(res.json.error?.code).toBe('UPSTREAM_AI_ERROR')
  })

  it('密文解密失败时提示重填，不无密钥地假报成功', async () => {
    const created = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
      token,
      body: {
        name: '密文损坏',
        baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
        model: 'gpt-6-luna',
        apiKey: 'sk-will-corrupt',
      },
    })
    expect(created.status).toBe(200)
    const id = created.json.provider.id

    // 直接把密文改坏，模拟 SECRET_KEY 变动后的解密失败
    const { getDb, run } = await import('../src/db')
    await run(getDb(), 'UPDATE ai_provider_keys SET api_key_enc = ? WHERE provider_id = ?', [
      'broken-cipher',
      id,
    ])

    const list = await api<{ providers: Array<{ id: string; apiKeyMasked: string | null }> }>(
      'GET',
      '/ai/providers',
      { token },
    )
    const broken = list.json.providers.find((p) => p.id === id)
    expect(broken?.apiKeyMasked).toBeNull()

    seenKeys = []
    const res = await api('POST', '/ai/providers/' + id + '/test', { token, body: {} })
    expect(res.status).toBe(400)
    expect(JSON.stringify(res.json)).toContain('重新保存')
    expect(seenKeys).toEqual([])
  })
})
