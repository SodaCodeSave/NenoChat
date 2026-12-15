import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-provider-patch-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''
let otherToken = ''

interface ProviderView {
  id: string
  name: string
  baseUrl: string
  model: string
  apiKeyMasked: string | null
  visionModel: string | null
  contextWindow: number | null
  models: Array<{ model: string; contextWindow?: number | null }>
  apiKeys?: Array<{
    id: string
    label: string
    apiKeyMasked: string | null
    models: string[]
    priority: number
    enabled: boolean
  }>
}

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

async function createProvider(name: string, apiKey: string): Promise<ProviderView> {
  const res = await api<{ provider: ProviderView }>('POST', '/ai/providers', {
    token,
    body: {
      name,
      baseUrl: 'https://example.com/v1',
      model: 'gpt-6-luna',
      apiKey,
    },
  })
  expect(res.status).toBe(200)
  return res.json.provider
}

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: {
      username: 'patch_user',
      password: 'pass12345',
      displayName: '修改测试',
      device: device('dev-patch'),
    },
  })
  token = reg.json.tokens.accessToken

  const other = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: {
      username: 'patch_other',
      password: 'pass12345',
      displayName: '其他用户',
      device: device('dev-patch-other'),
    },
  })
  otherToken = other.json.tokens.accessToken
})

afterAll(async () => {
  await app.close()
  const { closeDb } = await import('../src/db')
  closeDb()
  try {
    rmSync(dataDir, { recursive: true, force: true })
  } catch {
    /* 忽略 */
  }
})

describe('修改已有 AI 服务商', () => {
  it('局部修改不影响已存密钥', async () => {
    const provider = await createProvider('云端中转', 'sk-server-original-key')
    const res = await api<{ provider: ProviderView }>('PATCH', `/ai/providers/${provider.id}`, {
      token,
      body: { visionModel: 'qwen-vl-plus' },
    })

    expect(res.status).toBe(200)
    expect(res.json.provider.visionModel).toBe('qwen-vl-plus')
    expect(res.json.provider.apiKeyMasked).toMatch(/^sk-s\*/)
    expect(JSON.stringify(res.json)).not.toContain('sk-server-original-key')
  })

  it('API Key 可更新或清空，明文不回显', async () => {
    const provider = await createProvider('云端可改', 'sk-server-original-key')
    const changed = await api<{ provider: ProviderView }>('PATCH', `/ai/providers/${provider.id}`, {
      token,
      body: { apiKey: 'sk-server-replaced-key' },
    })
    expect(changed.status).toBe(200)
    expect(changed.json.provider.apiKeyMasked).toMatch(/^sk-s\*/)
    expect(JSON.stringify(changed.json)).not.toContain('sk-server-replaced-key')

    const cleared = await api<{ provider: ProviderView }>('PATCH', `/ai/providers/${provider.id}`, {
      token,
      body: { apiKey: '' },
    })
    expect(cleared.status).toBe(200)
    expect(cleared.json.provider.apiKeyMasked).toBeNull()
  })

  it('常规字段与上下文窗口都能通过局部修改更新', async () => {
    const provider = await createProvider('常规字段', '')
    const res = await api<{ provider: ProviderView }>('PATCH', `/ai/providers/${provider.id}`, {
      token,
      body: {
        name: '新名称',
        baseUrl: 'https://new.example.com/v1',
        model: 'gpt-6-luna',
        contextWindow: 128000,
      },
    })
    expect(res.status).toBe(200)
    expect(res.json.provider.name).toBe('新名称')
    expect(res.json.provider.baseUrl).toBe('https://new.example.com/v1')
    expect(res.json.provider.model).toBe('gpt-6-luna')
    expect(res.json.provider.contextWindow).toBe(128000)
  })

  it('上下文窗口按模型保存，缺省值归一成 null', async () => {
    const provider = await createProvider('按模型配窗口', '')
    const res = await api<{ provider: ProviderView }>('PATCH', `/ai/providers/${provider.id}`, {
      token,
      body: {
        models: [
          { model: 'gpt-6-luna', enabled: true, contextWindow: 128000 },
          { model: 'gpt-6.2-sol', enabled: true },
        ],
      },
    })
    expect(res.status).toBe(200)
    expect(res.json.provider.models[0]?.contextWindow).toBe(128000)
    // 没传的模型补 null，客户端拿到的是确定值而不是 undefined
    expect(res.json.provider.models[1]?.contextWindow).toBeNull()
  })

  it('一个服务商可以挂多把 Key，各自绑定模型并整体替换', async () => {
    const res = await api<{ provider: ProviderView }>('POST', '/ai/providers', {
      token,
      body: {
        name: '多密钥服务商',
        baseUrl: 'https://multi.example.com/v1',
        model: 'gpt-6-luna',
        keys: [
          {
            label: '主力',
            apiKey: 'sk-main-key',
            models: ['gpt-6-luna', 'gpt-6.3-astra'],
            priority: 0,
            enabled: true,
          },
          { label: '兜底', apiKey: 'sk-backup-key', models: [], priority: 5, enabled: true },
        ],
      },
    })
    expect(res.status).toBe(200)
    const provider = res.json.provider
    expect(provider.apiKeys).toHaveLength(2)
    expect(provider.apiKeys?.[0]?.label).toBe('主力')
    expect(provider.apiKeys?.[0]?.models).toEqual(['gpt-6-luna', 'gpt-6.3-astra'])
    expect(provider.apiKeys?.[1]?.models).toEqual([])
    // 明文一律不回显，只给掩码
    expect(JSON.stringify(res.json)).not.toContain('sk-main-key')
    expect(provider.apiKeys?.[0]?.apiKeyMasked).toMatch(/^sk-m\*/)

    const keptId = provider.apiKeys![1]!.id
    const patched = await api<{ provider: ProviderView }>('PATCH', `/ai/providers/${provider.id}`, {
      token,
      // 只改标签、不带明文：密钥必须沿用
      body: { keys: [{ id: keptId, label: '兜底改', models: ['gpt-6.2-sol'], priority: 1 }] },
    })
    expect(patched.status).toBe(200)
    expect(patched.json.provider.apiKeys).toHaveLength(1)
    expect(patched.json.provider.apiKeys?.[0]?.label).toBe('兜底改')
    expect(patched.json.provider.apiKeys?.[0]?.models).toEqual(['gpt-6.2-sol'])
    expect(patched.json.provider.apiKeys?.[0]?.apiKeyMasked).toMatch(/^sk-b\*/)
  })

  it('新 Key 没有明文会被拒绝', async () => {
    const provider = await createProvider('缺密钥', '')
    const res = await api('PATCH', `/ai/providers/${provider.id}`, {
      token,
      body: { keys: [{ label: '新加的', models: [] }] },
    })
    expect(res.status).toBe(400)
    expect(res.json.error.code).toBe('VALIDATION')
  })

  it('同一模型多把 Key 时按优先级选，同级按最久未用轮转', async () => {
    const { rankProviderKeys } = await import('../src/services/ai-service')
    const row = (id: string, priority: number, models: string[], lastUsed: number | null) => ({
      id,
      provider_id: 'p',
      owner_id: 'o',
      label: id,
      api_key_enc: 'enc',
      models_json: models.length > 0 ? JSON.stringify(models) : null,
      priority,
      enabled: 1,
      last_used_at: lastUsed,
      created_at: 0,
      updated_at: 0,
      deleted_at: null,
    })

    const ranked = rankProviderKeys(
      [row('fallback', 0, [], null), row('slow', 5, ['gpt-6.3-astra'], null), row('fast', 1, ['gpt-6.3-astra'], 300)],
      'gpt-6.3-astra',
    )
    // 显式绑定永远排在兜底前面，绑定内部按优先级
    expect(ranked.map((item) => item.id)).toEqual(['fast', 'slow', 'fallback'])

    const rotated = rankProviderKeys(
      [row('a', 0, ['gpt-6.3-astra'], 200), row('b', 0, ['gpt-6.3-astra'], 100)],
      'gpt-6.3-astra',
    )
    expect(rotated.map((item) => item.id)).toEqual(['b', 'a'])

    // 其它模型的绑定不参与，落到兜底
    expect(rankProviderKeys([row('other', 0, ['gpt-6-luna'], 1), row('wild', 9, [], 2)], 'claude').map((i) => i.id)).toEqual(['wild'])
  })

  it('不能修改其他用户的服务商', async () => {
    const provider = await createProvider('他人不可改', '')
    const res = await api('PATCH', `/ai/providers/${provider.id}`, {
      token: otherToken,
      body: { name: '被篡改' },
    })
    expect(res.status).toBe(404)
  })

  it('非法字段仍然被拒绝', async () => {
    const provider = await createProvider('校验仍在', '')
    const res = await api('PATCH', `/ai/providers/${provider.id}`, {
      token,
      body: { baseUrl: 'x' },
    })
    expect(res.status).toBe(400)
    expect(res.json.error.code).toBe('VALIDATION')
  })
})
