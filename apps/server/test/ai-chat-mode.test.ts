import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-chat-mode-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''
let otherToken = ''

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

async function createProvider(name: string): Promise<string> {
  const res = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
    token,
    body: {
      name,
      baseUrl: 'https://example.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-chat-mode-test',
      keyLocation: 'local',
    },
  })
  expect(res.status).toBe(200)
  return res.json.provider.id
}

async function createPersona(body: Record<string, unknown>): Promise<{
  id: string
  defaultChatMode?: string
}> {
  const res = await api<{ persona: { id: string; defaultChatMode?: string } }>('POST', '/ai/personas', {
    token,
    body: { systemPrompt: '你是我的朋友。', ...body },
  })
  expect(res.status).toBe(200)
  return res.json.persona
}

async function openConversation(personaId: string, providerId: string): Promise<string> {
  const res = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
    token,
    body: { personaId, providerId },
  })
  expect(res.status).toBe(200)
  return res.json.conversation.id
}

/** 当前用户名下所有 AI 会话的模式，按会话 id 索引 */
async function modes(): Promise<Record<string, string>> {
  const res = await api<{ sessions: Array<{ conversationId: string; chatMode: string }> }>(
    'GET',
    '/ai/sessions',
    { token },
  )
  expect(res.status).toBe(200)
  return Object.fromEntries(res.json.sessions.map((item) => [item.conversationId, item.chatMode]))
}

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const mine = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: { username: 'mode_user', password: 'pass12345', displayName: '模式用户', device: device('dev-a') },
  })
  token = mine.json.tokens.accessToken

  const other = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: { username: 'mode_other', password: 'pass12345', displayName: '别人', device: device('dev-b') },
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

describe('会话对话模式', () => {
  it('角色设了默认扮演模式，新会话继承它；没设就是日常', async () => {
    const providerId = await createProvider('模式服务商')

    const roleplay = await createPersona({ name: '酒保', defaultChatMode: 'roleplay' })
    expect(roleplay.defaultChatMode).toBe('roleplay')
    const roleplayConversation = await openConversation(roleplay.id, providerId)

    const plain = await createPersona({ name: '日常朋友' })
    expect(plain.defaultChatMode).toBe('daily')
    const plainConversation = await openConversation(plain.id, providerId)

    const map = await modes()
    expect(map[roleplayConversation]).toBe('roleplay')
    expect(map[plainConversation]).toBe('daily')
  })

  it('切换只改当前会话，角色的默认值不受影响', async () => {
    const providerId = await createProvider('切换服务商')
    const persona = await createPersona({ name: '可切换角色' })
    const conversationId = await openConversation(persona.id, providerId)
    expect((await modes())[conversationId]).toBe('daily')

    const patched = await api<{ chatMode: string }>('PATCH', `/ai/conversations/${conversationId}/mode`, {
      token,
      body: { chatMode: 'roleplay' },
    })
    expect(patched.status).toBe(200)
    expect(patched.json.chatMode).toBe('roleplay')
    expect((await modes())[conversationId]).toBe('roleplay')

    // 角色那列只决定新会话的初值，切换会话不该把它一起改掉
    const personas = await api<{ personas: Array<{ id: string; defaultChatMode: string }> }>(
      'GET',
      '/ai/personas',
      { token },
    )
    expect(personas.json.personas.find((item) => item.id === persona.id)!.defaultChatMode).toBe('daily')

    // 切回日常同样生效
    const back = await api<{ chatMode: string }>('PATCH', `/ai/conversations/${conversationId}/mode`, {
      token,
      body: { chatMode: 'daily' },
    })
    expect(back.json.chatMode).toBe('daily')
    expect((await modes())[conversationId]).toBe('daily')
  })

  it('非法模式值被拒绝', async () => {
    const providerId = await createProvider('校验服务商')
    const persona = await createPersona({ name: '校验角色' })
    const conversationId = await openConversation(persona.id, providerId)

    const bad = await api('PATCH', `/ai/conversations/${conversationId}/mode`, {
      token,
      body: { chatMode: 'rpg' },
    })
    expect(bad.status).toBe(400)
    expect((await modes())[conversationId]).toBe('daily')
  })

  it('别人的会话不能切换', async () => {
    const providerId = await createProvider('越权服务商')
    const persona = await createPersona({ name: '越权角色' })
    const conversationId = await openConversation(persona.id, providerId)

    const denied = await api('PATCH', `/ai/conversations/${conversationId}/mode`, {
      token: otherToken,
      body: { chatMode: 'roleplay' },
    })
    expect(denied.status).toBe(403)
    expect((await modes())[conversationId]).toBe('daily')
  })

  it('不存在的会话返回 404', async () => {
    const missing = await api('PATCH', '/ai/conversations/conv-missing/mode', {
      token,
      body: { chatMode: 'roleplay' },
    })
    expect(missing.status).toBe(404)
  })
})
