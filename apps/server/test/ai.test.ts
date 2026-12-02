import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-ai-'))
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

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: { username: 'ai_user', password: 'pass12345', displayName: 'AI 用户', device: device('dev-ai') },
  })
  token = reg.json.tokens.accessToken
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

describe('AI 服务商与角色', () => {
  it('API Key 一律加密存储，只返回掩码', async () => {
    const created = await api<{ provider: { id: string; apiKeyMasked: string | null } }>('POST', '/ai/providers', {
      token,
      body: {
        name: '云端中转',
        baseUrl: 'https://example.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-server-side-secret-key',
      },
    })
    expect(created.status).toBe(200)
    expect(created.json.provider.apiKeyMasked).toMatch(/^sk-s\*+[\w-]{4}$/)
    expect(JSON.stringify(created.json)).not.toContain('sk-server-side-secret-key')
  })

  it('创建角色并校验必填字段', async () => {
    const ok = await api<{ persona: { id: string; name: string; replyStyle: string } }>('POST', '/ai/personas', {
      token,
      body: { name: '小禾', systemPrompt: '你是一个温柔的朋友。', replyStyle: 'chatty' },
    })
    expect(ok.status).toBe(200)
    expect(ok.json.persona.name).toBe('小禾')

    const bad = await api('POST', '/ai/personas', { token, body: { name: '', systemPrompt: '' } })
    expect(bad.status).toBe(400)
    expect(bad.json.error.code).toBe('VALIDATION')
  })
})

describe('AI 会话', () => {
  it('同一角色重复打开会复用同一个会话，并写入开场白', async () => {
    const persona = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
      token,
      body: { name: '开场测试', systemPrompt: '你是朋友。', greeting: '在吗？' },
    })
    const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
      token,
      body: {
        name: 'p1',
        baseUrl: 'https://example.com/v1',
        model: 'gpt-4o-mini',
        apiKey: 'sk-x',
        keyLocation: 'local',
      },
    })

    const first = await api<{ conversation: { id: string; type: string; name: string } }>(
      'POST',
      '/ai/conversations',
      { token, body: { personaId: persona.json.persona.id, providerId: provider.json.provider.id } },
    )
    expect(first.status).toBe(200)
    expect(first.json.conversation.type).toBe('ai')
    expect(first.json.conversation.name).toBe('开场测试')

    const second = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
      token,
      body: { personaId: persona.json.persona.id },
    })
    expect(second.json.conversation.id).toBe(first.json.conversation.id)

    const messages = await api<{ messages: Array<{ content: string; senderType: string }> }>(
      'GET',
      `/conversations/${first.json.conversation.id}/messages?limit=20`,
      { token },
    )
    expect(messages.json.messages.some((m) => m.senderType === 'ai' && m.content === '在吗？')).toBe(true)
  })

  it('AI 分条消息带 generationId 与 index，便于前端合并渲染', async () => {
    const persona = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
      token,
      body: { name: '分条测试', systemPrompt: '你是朋友。' },
    })
    const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
      token,
      body: { name: 'p2', baseUrl: 'https://example.com/v1', model: 'm' },
    })
    const conv = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
      token,
      body: { personaId: persona.json.persona.id, providerId: provider.json.provider.id },
    })
    const conversationId = conv.json.conversation.id

    for (let index = 0; index < 3; index++) {
      const res = await api<{ message: { aiGenerationId: string; aiIndex: number; senderType: string } }>(
        'POST',
        `/ai/conversations/${conversationId}/messages`,
        {
          token,
          body: { generationId: 'gen-test', index, content: `第 ${index + 1} 段` },
        },
      )
      expect(res.status).toBe(200)
      expect(res.json.message.aiGenerationId).toBe('gen-test')
      expect(res.json.message.aiIndex).toBe(index)
      expect(res.json.message.senderType).toBe('ai')
    }
  })

  it('记忆可写入、可读取、可编辑、可忘记', async () => {
    const persona = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
      token,
      body: { name: '记忆测试', systemPrompt: '你是朋友。' },
    })
    const conv = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
      token,
      body: { personaId: persona.json.persona.id },
    })
    const conversationId = conv.json.conversation.id

    const write = await api('POST', `/ai/conversations/${conversationId}/memory`, {
      token,
      body: {
        summary: { fromSeq: 0, toSeq: 10, text: '对方在准备一个项目，最近常喝美式。' },
        facts: [
          { subject: 'user', key: 'drink', value: '美式咖啡', confidence: 0.9 },
          { subject: 'relation', key: 'project', value: '在做聊天软件', confidence: 0.8 },
        ],
        items: [{ scope: 'global', kind: 'plan', content: '下个月要搬家', importance: 0.8 }],
      },
    })
    expect(write.status).toBe(200)

    const memory = await api<{
      profile: string | null
      summaries: unknown[]
      items: Array<{ id: string; scope: string; content: string; importance: number }>
    }>('GET', `/ai/conversations/${conversationId}/memory`, { token })
    expect(memory.json.summaries).toHaveLength(1)
    expect(memory.json.items).toHaveLength(3)
    // 旧的扁平事实按 conversation 作用域落库，内容拼成自包含的一句
    expect(memory.json.items.filter((item) => item.scope === 'conversation')).toHaveLength(2)
    expect(memory.json.items.find((item) => item.content.includes('drink'))?.content).toContain('美式咖啡')

    const plan = memory.json.items.find((item) => item.content.includes('搬家'))!
    const pinned = await api('PATCH', `/ai/conversations/${conversationId}/memory/items/${plan.id}`, {
      token,
      body: { importance: 1, content: '下个月要搬到城西' },
    })
    expect(pinned.status).toBe(200)

    const afterPin = await api<{ items: Array<{ id: string; content: string; importance: number }> }>(
      'GET',
      `/ai/conversations/${conversationId}/memory`,
      { token },
    )
    const edited = afterPin.json.items.find((item) => item.id === plan.id)!
    expect(edited.content).toBe('下个月要搬到城西')
    expect(edited.importance).toBe(1)

    const forgotten = afterPin.json.items.find((item) => item.content.includes('drink'))!
    const removed = await api('DELETE', `/ai/conversations/${conversationId}/memory/items/${forgotten.id}`, {
      token,
    })
    expect(removed.status).toBe(200)

    const after = await api<{ items: Array<{ id: string }> }>(
      'GET',
      `/ai/conversations/${conversationId}/memory`,
      { token },
    )
    // 忘记是标记失效，不物理删除：面板仍能看到这条历史，但不再进入检索
    expect(after.json.items.find((item) => item.id === forgotten.id)).toBeTruthy()
  })

  it('没有配置 API Key 的服务商调用服务端生成会被拒绝', async () => {
    const persona = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
      token,
      body: { name: '拒绝测试', systemPrompt: '你是朋友。' },
    })
    const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
      token,
      body: { name: 'p3', baseUrl: 'https://example.com/v1', model: 'm' },
    })
    const conv = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
      token,
      body: { personaId: persona.json.persona.id, providerId: provider.json.provider.id },
    })

    const res = await api('POST', '/ai/generations', {
      token,
      body: {
        conversationId: conv.json.conversation.id,
        content: '在吗',
        clientNonce: 'n-1',
        providerId: provider.json.provider.id,
      },
    })
    expect(res.status).toBe(502)
  })
})

describe('角色自动进入消息与通讯录', () => {
  it('创建角色即自动生成 AI 会话，名称与头像取自角色', async () => {
    const created = await api<{ persona: { id: string; name: string; inContacts: boolean } }>(
      'POST',
      '/ai/personas',
      {
        token,
        body: {
          name: '自动上架',
          systemPrompt: '你是朋友。',
          avatarUrl: '/files/avatars/aa/bb/x.png',
          interests: ['咖啡', '猫'],
          card: '你住在一间临街旧书店的楼上。',
        },
      },
    )
    expect(created.status).toBe(200)
    expect(created.json.persona.inContacts).toBe(true)

    const list = await api<{ conversations: Array<{ id: string; type: string; name: string; avatarUrl: string | null; aiPersonaId: string | null }> }>(
      'GET',
      '/conversations',
      { token },
    )
    const found = list.json.conversations.find((c) => c.aiPersonaId === created.json.persona.id)
    expect(found).toBeTruthy()
    expect(found!.type).toBe('ai')
    expect(found!.name).toBe('自动上架')
    expect(found!.avatarUrl).toBe('/files/avatars/aa/bb/x.png')
  })

  it('兴趣与角色卡可往返读写', async () => {
    const created = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
      token,
      body: {
        name: '设定测试',
        systemPrompt: '你是朋友。',
        interests: ['独立音乐', '深夜写代码'],
        card: '你有一只叫年糕的橘猫。',
        cardFilename: 'card.md',
      },
    })
    const list = await api<{ personas: Array<{ id: string; interests: string[]; card: string | null; cardFilename: string | null }> }>(
      'GET',
      '/ai/personas',
      { token },
    )
    const found = list.json.personas.find((p) => p.id === created.json.persona.id)!
    expect(found.interests).toEqual(['独立音乐', '深夜写代码'])
    expect(found.card).toContain('年糕')
    expect(found.cardFilename).toBe('card.md')
  })

  it('关系阶段与描述可往返读写，null 清空、缺省保留', async () => {
    const created = await api<{ persona: { id: string; relationship: { stage: string; description: string } | null } }>(
      'POST',
      '/ai/personas',
      {
        token,
        body: {
          name: '关系测试',
          systemPrompt: '你是朋友。',
          relationship: { stage: 'friend', description: '认识半年，经常一起吃饭。' },
        },
      },
    )
    expect(created.status).toBe(200)
    expect(created.json.persona.relationship).toEqual({
      stage: 'friend',
      description: '认识半年，经常一起吃饭。',
    })

    // 更新阶段与描述
    const patched = await api<{ persona: { relationship: { stage: string; description: string } | null } }>(
      'PATCH',
      `/ai/personas/${created.json.persona.id}`,
      { token, body: { relationship: { stage: 'close_friend', description: '已经无话不谈。' } } },
    )
    expect(patched.status).toBe(200)
    expect(patched.json.persona.relationship).toEqual({
      stage: 'close_friend',
      description: '已经无话不谈。',
    })

    // 不传 relationship 的 PATCH 不动关系
    const untouched = await api<{ persona: { relationship: { stage: string } | null } }>(
      'PATCH',
      `/ai/personas/${created.json.persona.id}`,
      { token, body: { name: '关系改名' } },
    )
    expect(untouched.status).toBe(200)
    expect(untouched.json.persona.relationship?.stage).toBe('close_friend')

    // null 清掉关系；空描述等价于清掉
    const cleared = await api<{ persona: { relationship: unknown } }>(
      'PATCH',
      `/ai/personas/${created.json.persona.id}`,
      { token, body: { relationship: null } },
    )
    expect(cleared.status).toBe(200)
    expect(cleared.json.persona.relationship).toBeNull()

    const blanked = await api<{ persona: { relationship: unknown } }>(
      'PATCH',
      `/ai/personas/${created.json.persona.id}`,
      { token, body: { relationship: { stage: 'partner', description: '   ' } } },
    )
    expect(blanked.json.persona.relationship).toBeNull()
  })

  it('关系系统总闸默认开启，可即时关闭再打开', async () => {
    const read = await api<{ settings: { relationshipEnabled: boolean } }>('GET', '/ai/settings', { token })
    expect(read.status).toBe(200)
    expect(read.json.settings.relationshipEnabled).toBe(true)

    const off = await api<{ settings: { relationshipEnabled: boolean } }>('PATCH', '/ai/settings', {
      token,
      body: { relationshipEnabled: false },
    })
    expect(off.status).toBe(200)
    expect(off.json.settings.relationshipEnabled).toBe(false)

    const on = await api<{ settings: { relationshipEnabled: boolean } }>('PATCH', '/ai/settings', {
      token,
      body: { relationshipEnabled: true },
    })
    expect(on.json.settings.relationshipEnabled).toBe(true)
  })

  it('默认模型设置可往返读写：主模型/识图/记忆/动态与高级模式', async () => {
    const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
      token,
      body: { name: '默认模型测试', baseUrl: 'https://example.com/v1', model: 'base-model', apiKey: 'sk-x' },
    })
    const providerId = provider.json.provider.id

    const read = await api<{ settings: { advancedMode: boolean; defaultModel: string | null } }>(
      'GET',
      '/ai/settings',
      { token },
    )
    expect(read.status).toBe(200)
    expect(read.json.settings.advancedMode).toBe(false)
    expect(read.json.settings.defaultModel).toBeNull()

    const patch = await api<{ settings: Record<string, unknown> }>('PATCH', '/ai/settings', {
      token,
      body: {
        defaultModelProviderId: providerId,
        defaultModel: 'main-model',
        visionModelProviderId: providerId,
        visionModel: 'vision-model',
        memoryModel: 'memory-model',
        momentsModelProviderId: providerId,
        momentsModel: 'moments-model',
        advancedMode: true,
      },
    })
    expect(patch.status).toBe(200)
    expect(patch.json.settings.defaultModel).toBe('main-model')
    expect(patch.json.settings.visionModel).toBe('vision-model')
    expect(patch.json.settings.memoryModel).toBe('memory-model')
    expect(patch.json.settings.momentsModel).toBe('moments-model')
    expect(patch.json.settings.advancedMode).toBe(true)

    // 模型或服务商清空都视为取消该项；高级模式开关独立保存
    const cleared = await api<{ settings: Record<string, unknown> }>('PATCH', '/ai/settings', {
      token,
      body: { defaultModel: null, visionModelProviderId: null, advancedMode: false },
    })
    expect(cleared.status).toBe(200)
    expect(cleared.json.settings.defaultModel).toBeNull()
    expect(cleared.json.settings.defaultModelProviderId).toBe(providerId)
    expect(cleared.json.settings.visionModelProviderId).toBeNull()
    expect(cleared.json.settings.visionModel).toBe('vision-model')
    expect(cleared.json.settings.advancedMode).toBe(false)
  })

  it('上下文窗口设置：默认均衡档，换档位套预设，单字段改动只动那一项', async () => {
    const read = await api<{ settings: { contextLimits: Record<string, number | string> } }>(
      'GET',
      '/ai/settings',
      { token },
    )
    expect(read.status).toBe(200)
    expect(read.json.settings.contextLimits).toMatchObject({
      tier: 'balanced',
      historyMessages: 30,
      historyTokens: 2200,
    })

    // 只传 tier：整套值按新档位预设重算，不与旧档位的数字混搭
    const lean = await api<{ settings: { contextLimits: Record<string, number | string> } }>(
      'PATCH',
      '/ai/settings',
      { token, body: { contextLimits: { tier: 'lean' } } },
    )
    expect(lean.status).toBe(200)
    expect(lean.json.settings.contextLimits).toMatchObject({
      tier: 'lean',
      historyMessages: 12,
      historyTokens: 1200,
      personaTokens: 1200,
      memoryTokens: 300,
      connectorTokens: 700,
    })

    // 同档位下只改一个字段：其它值保持不动
    const tuned = await api<{ settings: { contextLimits: Record<string, number | string> } }>(
      'PATCH',
      '/ai/settings',
      { token, body: { contextLimits: { historyMessages: 20 } } },
    )
    expect(tuned.json.settings.contextLimits).toMatchObject({
      tier: 'lean',
      historyMessages: 20,
      historyTokens: 1200,
      connectorTokens: 700,
    })

    // 越界值走 schema 校验被拒
    const invalid = await api<{ error: unknown }>('PATCH', '/ai/settings', {
      token,
      body: { contextLimits: { historyMessages: 1 } },
    })
    expect(invalid.status).toBe(400)
  })

  it('inContacts=false 不建会话', async () => {
    const created = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
      token,
      body: { name: '隐身角色', systemPrompt: '你是朋友。', inContacts: false },
    })
    const list = await api<{ conversations: Array<{ aiPersonaId: string | null }> }>('GET', '/conversations', {
      token,
    })
    expect(list.json.conversations.some((c) => c.aiPersonaId === created.json.persona.id)).toBe(false)
  })

  it('改名换头像会同步到已有会话', async () => {
    const created = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
      token,
      body: { name: '改名前', systemPrompt: '你是朋友。' },
    })
    const before = await api<{ conversations: Array<{ id: string; aiPersonaId: string | null }> }>(
      'GET',
      '/conversations',
      { token },
    )
    const conversationId = before.json.conversations.find((c) => c.aiPersonaId === created.json.persona.id)!.id

    await api('PATCH', `/ai/personas/${created.json.persona.id}`, {
      token,
      body: { name: '改名后', avatarUrl: '/files/avatars/cc/dd/y.png' },
    })

    const after = await api<{ conversations: Array<{ id: string; name: string; avatarUrl: string | null }> }>(
      'GET',
      '/conversations',
      { token },
    )
    const updated = after.json.conversations.find((c) => c.id === conversationId)!
    expect(updated.name).toBe('改名后')
    expect(updated.avatarUrl).toBe('/files/avatars/cc/dd/y.png')
  })

  it('删除角色后会话从列表消失', async () => {
    const created = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
      token,
      body: { name: '待删除', systemPrompt: '你是朋友。' },
    })

    const del = await api('DELETE', `/ai/personas/${created.json.persona.id}`, { token })
    expect(del.status).toBe(200)

    const list = await api<{ conversations: Array<{ aiPersonaId: string | null }> }>('GET', '/conversations', {
      token,
    })
    expect(list.json.conversations.some((c) => c.aiPersonaId === created.json.persona.id)).toBe(false)
  })

  it('AI 消息带 personaId，同 nonce 只落一条', async () => {
    const created = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
      token,
      body: { name: '身份测试', systemPrompt: '你是朋友。' },
    })
    const conv = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
      token,
      body: { personaId: created.json.persona.id },
    })
    const conversationId = conv.json.conversation.id

    const body = {
      generationId: 'gen-identity',
      index: 0,
      content: '在的',
      clientNonce: 'nonce-identity-1',
    }
    const first = await api<{ message: { id: string; meta: { ai?: { personaId?: string } } } }>(
      'POST',
      `/ai/conversations/${conversationId}/messages`,
      { token, body },
    )
    expect(first.json.message.meta.ai?.personaId).toBe(created.json.persona.id)

    const second = await api<{ message: { id: string } }>(
      'POST',
      `/ai/conversations/${conversationId}/messages`,
      { token, body },
    )
    expect(second.json.message.id).toBe(first.json.message.id)

    const page = await api<{ messages: Array<{ id: string }> }>(
      'GET',
      `/conversations/${conversationId}/messages?limit=50`,
      { token },
    )
    expect(page.json.messages.filter((m) => m.id === first.json.message.id)).toHaveLength(1)
  })
})
