import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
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
      model: 'gpt-6-luna',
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

  it('同一会话从日常切到扮演后，下一次实际模型请求带上本轮场景；切回日常后消失', async () => {
    let upstreamMessages: Array<{ role: string; content: string }> = []
    const server = createServer(async (request, response) => {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      upstreamMessages = JSON.parse(Buffer.concat(chunks).toString()).messages
      const inScene = upstreamMessages.some((message) => message.content.startsWith('【本轮场景】'))
      const content = inScene ? '*把菜单推过来* 想喝什么？' : '我在屏幕这边呢。'
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ choices: [{ message: { content } }] }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('测试模型地址不可用')
      const { json: { provider }, status } = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
        token,
        body: { name: '场景模型', baseUrl: `http://127.0.0.1:${address.port}/v1`, model: 'test-model' },
      })
      expect(status).toBe(200)
      const persona = await createPersona({ name: '场景角色' })
      const conversationId = await openConversation(persona.id, provider.id)
      expect((await api('PATCH', '/ai/settings', {
        token,
        body: { streamEnabled: false, segmentEnabled: false },
      })).status).toBe(200)

      async function generate(clientNonce: string, extra: Record<string, unknown> = {}, url = '/ai/generations') {
        const result = await api<{ generation: { generationId: string } }>('POST', url, {
          token,
          body: { conversationId, clientNonce, content: '在吗？', ...extra },
        })
        expect(result.status).toBe(200)
        return vi.waitFor(async () => {
          const { json } = await api<{ messages: Array<{ content: string; aiGenerationId?: string }> }>(
            'GET', `/conversations/${conversationId}/messages`, { token },
          )
          const reply = json.messages.find((message) => message.aiGenerationId === result.json.generation.generationId)
          expect(reply).toBeDefined()
          return reply!.content
        })
      }

      const modeUrl = `/ai/conversations/${conversationId}/mode`
      expect(await generate('scene-before')).toBe('我在屏幕这边呢。')
      expect((await api('PATCH', modeUrl, { token, body: { chatMode: 'roleplay' } })).status).toBe(200)
      const sceneUrl = `/ai/conversations/${conversationId}/current-scene`
      expect((await api('PATCH', sceneUrl, {
        token,
        body: { currentScene: '  傍晚，书店里躲雨。  ' },
      })).json).toEqual({ currentScene: '傍晚，书店里躲雨。', editable: true })
      expect((await api('PATCH', sceneUrl, { token, body: { currentScene: 'a'.repeat(501) } })).status).toBe(400)
      expect((await api('PATCH', sceneUrl, { token: otherToken, body: { currentScene: null } })).status).toBe(403)
      expect((await api('GET', sceneUrl, { token: otherToken })).status).toBe(403)
      expect((await api('GET', sceneUrl, { token })).json).toEqual({ currentScene: '傍晚，书店里躲雨。', editable: true })
      const otherPersona = await createPersona({ name: '另一个角色', defaultChatMode: 'roleplay' })
      const otherConversation = await openConversation(otherPersona.id, provider.id)
      expect((await api('GET', `/ai/conversations/${otherConversation}/current-scene`, { token })).json)
        .toEqual({ currentScene: null, editable: true })

      expect(await generate('scene-after')).toBe('*把菜单推过来* 想喝什么？')
      const history = upstreamMessages.findIndex((message) => message.role === 'assistant' && message.content === '我在屏幕这边呢。')
      const guidance = upstreamMessages.findIndex((message) => message.role === 'system' && message.content.startsWith('【本轮场景】'))
      expect(history).toBeGreaterThanOrEqual(0)
      expect(guidance).toBeGreaterThan(history)
      expect(upstreamMessages[guidance]!.content).toContain('同一现场')
      expect(upstreamMessages[guidance]!.content).toContain('用 *动作* 标记')
      expect(upstreamMessages[guidance]!.content).toContain('当前场景：傍晚，书店里躲雨。')
      const replyText = '*把菜单推过来* 想喝什么？'
      const { json: { messages } } = await api<{ messages: Array<{ id: string; content: string }> }>(
        'GET', `/conversations/${conversationId}/messages`, { token },
      )
      const reply = messages.find((message) => message.content === replyText)!
      expect(await generate('scene-regenerate', { content: '', mode: 'regenerate', regenerateMessageId: reply.id }))
        .toBe(replyText)
      expect(upstreamMessages.some((message) => message.content.includes('当前场景：傍晚，书店里躲雨。'))).toBe(true)
      expect(await generate('scene-continue', { content: '请续写', mode: 'continue' })).toBe(replyText)
      expect(upstreamMessages.some((message) => message.content.includes('当前场景：傍晚，书店里躲雨。'))).toBe(true)
      const { json: original, status: originalStatus } = await api<{ message: { id: string } }>('POST', '/messages', {
        token,
        body: { conversationId, clientNonce: 'scene-retry-user', type: 'text', content: '这里能躲雨吗？' },
      })
      expect(originalStatus).toBe(200)
      expect(await generate('scene-retry', { content: '', retryUserMessageId: original.message.id }, '/ai/generations/retry'))
        .toBe(replyText)
      expect(upstreamMessages.some((message) => message.content.includes('当前场景：傍晚，书店里躲雨。'))).toBe(true)
      expect((await api('PATCH', modeUrl, { token, body: { chatMode: 'daily' } })).status).toBe(200)
      expect(await generate('scene-back')).toBe('我在屏幕这边呢。')
      expect(upstreamMessages.some((message) => message.content.startsWith('【本轮场景】'))).toBe(false)
      expect(upstreamMessages.some((message) => message.content.includes('书店里躲雨'))).toBe(false)
      expect((await api('PATCH', sceneUrl, { token, body: { currentScene: null } })).status).toBe(403)
      expect((await api('PATCH', modeUrl, { token, body: { chatMode: 'roleplay' } })).status).toBe(200)
      expect((await api('GET', sceneUrl, { token })).json.currentScene).toBe('傍晚，书店里躲雨。')
      expect((await api('PATCH', sceneUrl, { token, body: { currentScene: null } })).json.currentScene).toBeNull()
      expect(await generate('scene-cleared')).toBe('*把菜单推过来* 想喝什么？')
      expect(upstreamMessages.some((message) => message.content.includes('书店里躲雨'))).toBe(false)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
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
