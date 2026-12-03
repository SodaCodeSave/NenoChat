import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-agent-test-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.REGISTRATION_MODE = 'open'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance

interface Session {
  accessToken: string
  user: { id: string; username: string }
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

async function register(username: string, deviceId: string): Promise<Session> {
  const res = await api<{ user: { id: string; username: string }; tokens: { accessToken: string } }>(
    'POST',
    '/auth/register',
    { body: { username, password: 'pass12345', displayName: username, device: device(deviceId) } },
  )
  if (res.status !== 200) throw new Error(`注册失败: ${JSON.stringify(res.json)}`)
  return { accessToken: res.json.tokens.accessToken, user: res.json.user }
}

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()
  // 这些用例验证助手本身的行为，先把服务器总开关打开
  const { getDb } = await import('../src/db')
  const { setAgentEnabled } = await import('../src/services/server-settings-service')
  await setAgentEnabled(getDb(), true)
})

afterAll(async () => {
  await app.close()
  const { closeDb } = await import('../src/db')
  await closeDb()
  try {
    rmSync(dataDir, { recursive: true, force: true })
  } catch {
    /* 临时目录残留不影响测试结果 */
  }
})

describe('内置助手', () => {
  let alice: Session

  beforeAll(async () => {
    alice = await register('agentalice', 'dev-agent-a')
  })

  it('多次 ensure 只建一条会话，开场白也只发一条', async () => {
    const first = await api<{ state: { conversationId: string; configured: boolean } }>(
      'POST',
      '/agent/ensure',
      { token: alice.accessToken },
    )
    expect(first.status).toBe(200)
    expect(first.json.state.configured).toBe(false)

    const second = await api<{ state: { conversationId: string } }>('POST', '/agent/ensure', {
      token: alice.accessToken,
    })
    expect(second.json.state.conversationId).toBe(first.json.state.conversationId)

    const list = await api<{ conversations: Array<{ id: string; type: string; pinnedAt: number | null }> }>(
      'GET',
      '/conversations',
      { token: alice.accessToken },
    )
    const agentConvs = list.json.conversations.filter((c) => c.type === 'ai')
    expect(agentConvs).toHaveLength(1)
    // 助手会话置顶，且只置顶自己
    expect(agentConvs[0]!.pinnedAt).toBeTruthy()

    const messages = await api<{ messages: Array<{ content: string; senderType: string }> }>(
      'GET',
      `/conversations/${first.json.state.conversationId}/messages`,
      { token: alice.accessToken },
    )
    expect(messages.json.messages).toHaveLength(1)
    expect(messages.json.messages[0]!.senderType).toBe('ai')
  })

  it('系统角色不会出现在人格列表接口之外的可编辑路径上', async () => {
    const personas = await api<{ personas: Array<{ id: string; isSystem: boolean; avatarUrl: string | null }> }>(
      'GET',
      '/ai/personas',
      { token: alice.accessToken },
    )
    const system = personas.json.personas.find((p) => p.isSystem)
    expect(system).toBeTruthy()
    // 头像走品牌标记，客户端渲染软件 LOGO
    expect(system!.avatarUrl).toBe('brand:neno')

    const patch = await api('PATCH', `/ai/personas/${system!.id}`, {
      token: alice.accessToken,
      body: { name: '改个名' },
    })
    expect(patch.status).toBe(403)

    const remove = await api('DELETE', `/ai/personas/${system!.id}`, { token: alice.accessToken })
    expect(remove.status).toBe(403)
  })

  it('收尾时写入默认模型并把 configured 置真', async () => {
    const created = await api<{ provider: { id: string; name: string } }>('POST', '/ai/providers', {
      token: alice.accessToken,
      body: {
        name: 'OpenAI',
        // 指到必然连不上的地址：生成会立刻失败，不拖慢也不出网
        baseUrl: 'http://127.0.0.1:1/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-test-1234567890',
      },
    })
    expect(created.status).toBe(200)

    const done = await api<{ state: { configured: boolean; model: string | null } }>(
      'POST',
      '/agent/complete',
      {
        token: alice.accessToken,
        body: { providerId: created.json.provider.id, model: 'gpt-4o-mini' },
      },
    )
    expect(done.status).toBe(200)
    expect(done.json.state.configured).toBe(true)

    const settings = await api<{ settings: { defaultModel: string | null; defaultModelProviderId: string | null } }>(
      'GET',
      '/ai/settings',
      { token: alice.accessToken },
    )
    expect(settings.json.settings.defaultModel).toBe('gpt-4o-mini')
    expect(settings.json.settings.defaultModelProviderId).toBe(created.json.provider.id)

    const state = await api<{ state: { configured: boolean } }>('GET', '/agent/state', {
      token: alice.accessToken,
    })
    expect(state.json.state.configured).toBe(true)
  })

  it('应用结果回传后不落用户消息，只让助手接着回复', async () => {
    const state = await api<{ state: { conversationId: string } }>('GET', '/agent/state', {
      token: alice.accessToken,
    })
    const conversationId = state.json.state.conversationId

    const res = await api('POST', '/agent/actions/result', {
      token: alice.accessToken,
      body: {
        conversationId,
        results: [{ type: 'set_theme', ok: true, message: '主题已改为深色' }],
      },
    })
    expect(res.status).toBe(200)
    expect(res.json.ok).toBe(true)

    const messages = await api<{ messages: Array<{ senderType: string }> }>(
      'GET',
      `/conversations/${conversationId}/messages`,
      { token: alice.accessToken },
    )
    // 结果回传走 systemNote，不该在聊天里多出一条用户消息
    expect(messages.json.messages.filter((m) => m.senderType === 'user')).toHaveLength(0)
  })

  it('别的会话不能冒充助手回传结果', async () => {
    const res = await api('POST', '/agent/actions/result', {
      token: alice.accessToken,
      body: {
        conversationId: 'not-a-real-conversation',
        results: [{ type: 'set_theme', ok: true }],
      },
    })
    expect(res.status).toBe(404)
  })

  it('收尾回执里不出现完整密钥', async () => {
    const state = await api<{ state: { conversationId: string } }>('GET', '/agent/state', {
      token: alice.accessToken,
    })
    const messages = await api<{ messages: Array<{ content: string }> }>(
      'GET',
      `/conversations/${state.json.state.conversationId}/messages`,
      { token: alice.accessToken },
    )
    const joined = messages.json.messages.map((m) => m.content).join('\n')
    expect(joined).toContain('gpt-4o-mini')
    expect(joined).not.toContain('sk-test-1234567890')
  })
})
