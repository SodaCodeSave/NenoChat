import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-roleplay-switch-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''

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
      model: 'gpt-6-luna',
      apiKey: 'sk-roleplay-switch',
      keyLocation: 'local',
    },
  })
  expect(res.status).toBe(200)
  return res.json.provider.id
}

async function createPersona(name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
    token,
    body: { name, systemPrompt: '你是我的朋友。', ...extra },
  })
  expect(res.status).toBe(200)
  return res.json.persona.id
}

async function setRoleplay(enabled: boolean): Promise<boolean> {
  const res = await api<{ settings: { roleplayEnabled: boolean } }>('PATCH', '/settings', {
    token,
    body: { roleplayEnabled: enabled },
  })
  expect(res.status).toBe(200)
  return res.json.settings.roleplayEnabled
}

/** 当前用户能看到的 AI 会话 id 集合 */
async function visibleAiConversations(): Promise<string[]> {
  const res = await api<{ conversations: Array<{ id: string; type: string }> }>('GET', '/conversations', { token })
  expect(res.status).toBe(200)
  return res.json.conversations.filter((item) => item.type === 'ai').map((item) => item.id)
}

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const mine = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: { username: 'roleplay_user', password: 'pass12345', displayName: '开关用户', device: device('dev-r') },
  })
  token = mine.json.tokens.accessToken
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

describe('角色扮演总开关', () => {
  let assistantConversationId = ''
  let roleplayConversationId = ''
  let assistantPersonaId = ''

  it('默认开着；关闭后写回 false 并保持', async () => {
    expect(await setRoleplay(false)).toBe(false)
    // 再写一次其它字段，不能把开关带回 true
    const again = await api<{ settings: { roleplayEnabled: boolean } }>('PATCH', '/settings', {
      token,
      body: { accent: 'blue' },
    })
    expect(again.json.settings.roleplayEnabled).toBe(false)
    expect(await setRoleplay(true)).toBe(true)
  })

  it('关闭后角色会话从列表隐去，只剩通用助手那一条', async () => {
    const providerId = await createProvider('开关服务商')
    const personaId = await createPersona('酒保', { defaultChatMode: 'roleplay' })
    const opened = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
      token,
      body: { personaId, providerId },
    })
    roleplayConversationId = opened.json.conversation.id

    expect(await setRoleplay(false)).toBe(false)

    const assistant = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
      token,
      body: { providerId },
    })
    expect(assistant.status).toBe(200)
    assistantConversationId = assistant.json.conversation.id

    // 再点一次「打开助手」必须复用同一条，不能多出一条空会话
    const second = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
      token,
      body: { providerId },
    })
    expect(second.json.conversation.id).toBe(assistantConversationId)

    const visible = await visibleAiConversations()
    expect(visible).toEqual([assistantConversationId])

    // 通用助手角色带 isAssistant 标记，和普通角色区分开
    const personas = await api<{ personas: Array<{ id: string; isAssistant?: boolean }> }>(
      'GET',
      '/ai/personas',
      { token },
    )
    const found = personas.json.personas.find((item) => item.isAssistant === true)
    expect(found).toBeTruthy()
    assistantPersonaId = found!.id
  })

  it('关闭扮演后「新建对话」能真正多开，空对话先复用', async () => {
    const providerId = await createProvider('多会话服务商')
    const first = await api<{ conversation: { id: string; name: string } }>('POST', '/ai/conversations', {
      token,
      body: { providerId, fresh: true },
    })
    expect(first.status).toBe(200)

    // 还没说过话的会话直接复用，连点不会堆出一串空行
    const again = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
      token,
      body: { providerId, fresh: true },
    })
    expect(again.json.conversation.id).toBe(first.json.conversation.id)

    // 说过话之后就是另一条了，用占位标题等第一句话来改名
    await api('POST', '/messages', {
      token,
      body: { conversationId: first.json.conversation.id, clientNonce: 'fresh-1', type: 'text', content: '今天天气如何' },
    })
    const second = await api<{ conversation: { id: string; name: string } }>('POST', '/ai/conversations', {
      token,
      body: { providerId, fresh: true },
    })
    expect(second.json.conversation.id).not.toBe(first.json.conversation.id)
    expect(second.json.conversation.name).toBe('新对话')
  })

  it('关闭后不允许把会话切回扮演，模式一律报日常', async () => {
    const providerId = await createProvider('拒绝服务商')
    const personaId = await createPersona('被隐藏的角色')
    const conversation = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
      token,
      body: { personaId, providerId },
    })
    const conversationId = conversation.json.conversation.id

    const rejected = await api('PATCH', `/ai/conversations/${conversationId}/mode`, {
      token,
      body: { chatMode: 'roleplay' },
    })
    expect(rejected.status).toBe(403)

    const res = await api<{ sessions: Array<{ conversationId: string; chatMode: string }> }>(
      'GET',
      '/ai/sessions',
      { token },
    )
    expect(res.status).toBe(200)
    expect(res.json.sessions.every((item) => item.chatMode === 'daily')).toBe(true)
  })

  it('通用助手不可被当成角色修改或删除', async () => {
    const patched = await api('PATCH', `/ai/personas/${assistantPersonaId}`, {
      token,
      body: { name: '被改名的助手' },
    })
    expect(patched.status).toBe(403)
    const removed = await api('DELETE', `/ai/personas/${assistantPersonaId}`, { token })
    expect(removed.status).toBe(403)
  })

  it('重新打开后角色会话回来，通用助手会话从角色列表隐去', async () => {
    expect(await setRoleplay(true)).toBe(true)

    const visible = await visibleAiConversations()
    // 角色会话回来了
    expect(visible).toContain(roleplayConversationId)
    // 通用助手的会话（可能叫「新对话」）绝不能混进角色扮演模式
    expect(visible).not.toContain(assistantConversationId)
    const list = await api<{ conversations: Array<{ id: string; type: string; aiPersonaId: string | null }> }>(
      'GET',
      '/conversations',
      { token },
    )
    const visibleAiPersonaIds = list.json.conversations
      .filter((item) => item.type === 'ai')
      .map((item) => item.aiPersonaId)
    expect(visibleAiPersonaIds.every((id) => id !== assistantPersonaId)).toBe(true)

    const res = await api<{ sessions: Array<{ conversationId: string; chatMode: string }> }>(
      'GET',
      '/ai/sessions',
      { token },
    )
    // 关掉开关期间库里那一行角色会话仍是 roleplay，只是列表接口改写成了 daily
    expect(res.json.sessions.some((item) => item.chatMode === 'roleplay')).toBe(true)
    // 通用助手的会话无论开关怎么切都只报日常
    expect(
      res.json.sessions.find((item) => item.conversationId === assistantConversationId)?.chatMode,
    ).toBe('daily')
  })

  it('扮演开着时没带 personaId 打开新对话也落到通用助手，不报角色不存在', async () => {
    const providerId = await createProvider('竞态服务商')
    const opened = await api<{ conversation: { id: string; aiPersonaId: string | null; name: string } }>(
      'POST',
      '/ai/conversations',
      { token, body: { providerId, fresh: true } },
    )
    expect(opened.status).toBe(200)
    expect(opened.json.conversation.aiPersonaId).toBe(assistantPersonaId)
    expect(opened.json.conversation.name).toBe('新对话')

    // 但角色扮演模式的会话列表里依然看不到它
    expect(await visibleAiConversations()).not.toContain(opened.json.conversation.id)
  })
})
