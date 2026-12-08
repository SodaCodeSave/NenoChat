import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildCharacterCardV2, type AiPersona } from '@nenochat/shared'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-persona-prompt-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''

interface PreviewBody {
  messages: Array<{ role: string; content: string }>
  parts: Array<{ label: string; source: string; tokens: number }>
  systemPromptMode: string
}

async function api<T = unknown>(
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

const joinedOf = (body: PreviewBody): string => body.messages.map((message) => message.content).join('\n\n')
const countOf = (text: string, needle: string): number => text.split(needle).length - 1

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: {
      username: 'prompt_user',
      password: 'pass12345',
      displayName: '阿岚',
      device: { id: 'dev-prompt', name: '设备', platform: 'win32', appVersion: '0.1.0' },
    },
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

const v2Payload = {
  name: '小禾',
  systemPrompt: '你是小禾，别自称助手。',
  description: '你叫小禾，住在旧书店楼上。',
  personality: '慢热、话少、爱观察。',
  scenario: '深夜的书店，只剩你们两个。',
  creatorNotes: '作者备注：不要外传',
  tags: ['治愈', '日常'],
  systemPromptMode: 'replace',
  speechStyle: '短句，偶尔只回一个「嗯」。',
  behaviorRules: '不主动打听对方的隐私。',
  exampleMessages: '<START>\n{{user}}: 还没睡？\n{{char}}: 嗯，在整理书。',
  postHistoryInstructions: '保持克制，最多两句话。',
  alternateGreetings: ['灯还亮着。', '要上来坐坐吗？'],
  greeting: '还没睡？',
  cardSpec: 'sillytavern_v2',
  cardRaw: JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: '小禾' } }),
}

describe('角色提示词的结构化字段', () => {
  it('完整 V2 字段可以往返读写', async () => {
    const created = await api<{ persona: AiPersona }>('POST', '/ai/personas', {
      token,
      body: { ...v2Payload, inContacts: false },
    })
    expect(created.status).toBe(200)

    const fetched = await api<{ personas: AiPersona[] }>('GET', '/ai/personas', { token })
    const persona = fetched.json.personas.find((item) => item.id === created.json.persona.id)!
    expect(persona.description).toBe(v2Payload.description)
    expect(persona.personality).toBe(v2Payload.personality)
    expect(persona.scenario).toBe(v2Payload.scenario)
    expect(persona.creatorNotes).toBe(v2Payload.creatorNotes)
    expect(persona.tags).toEqual(v2Payload.tags)
    expect(persona.systemPromptMode).toBe('replace')
    expect(persona.speechStyle).toBe(v2Payload.speechStyle)
    expect(persona.behaviorRules).toBe(v2Payload.behaviorRules)
    expect(persona.exampleMessages).toBe(v2Payload.exampleMessages)
    expect(persona.postHistoryInstructions).toBe(v2Payload.postHistoryInstructions)
    expect(persona.alternateGreetings).toEqual(v2Payload.alternateGreetings)
    expect(persona.cardSpec).toBe('sillytavern_v2')
  })

  it('局部更新只改传了的字段，其余保持原样', async () => {
    const created = await api<{ persona: AiPersona }>('POST', '/ai/personas', {
      token,
      body: { ...v2Payload, inContacts: false },
    })
    const id = created.json.persona.id

    const patched = await api<{ persona: AiPersona }>('PATCH', `/ai/personas/${id}`, {
      token,
      body: { scenario: '改成了白天的书店。' },
    })
    expect(patched.json.persona.scenario).toBe('改成了白天的书店。')
    expect(patched.json.persona.description).toBe(v2Payload.description)
    expect(patched.json.persona.postHistoryInstructions).toBe(v2Payload.postHistoryInstructions)
  })

  it('旧角色（只填了提示词）升级后新字段为空，行为保持不变', async () => {
    const created = await api<{ persona: AiPersona }>('POST', '/ai/personas', {
      token,
      body: { name: '旧角色', systemPrompt: '你是 {{user}} 的老朋友。', inContacts: false },
    })
    const persona = created.json.persona

    expect(persona.description).toBeNull()
    expect(persona.personality).toBeNull()
    expect(persona.scenario).toBeNull()
    expect(persona.systemPromptMode).toBe('append')
    expect(persona.exampleMessages).toBeNull()
    expect(persona.alternateGreetings).toEqual([])

    const preview = await api<PreviewBody>('POST', '/ai/prompt/preview', {
      token,
      body: { personaId: persona.id, userInput: '在吗' },
    })
    const text = joinedOf(preview.json)
    expect(preview.json.systemPromptMode).toBe('append')
    expect(text).toContain('正在对话的人叫「阿岚」')
    expect(text).toContain('你是 阿岚 的老朋友。')
    // 旧角色不会凭空多出结构化段落
    expect(text).not.toContain('【角色简介】')
    expect(text).not.toContain('【示例对话】')
  })

  it('允许保存空提示词：运行时用全局提示词', async () => {
    const created = await api<{ persona: AiPersona }>('POST', '/ai/personas', {
      token,
      body: { name: '没有提示词', systemPrompt: '', inContacts: false },
    })
    expect(created.status).toBe(200)

    const preview = await api<PreviewBody>('POST', '/ai/prompt/preview', {
      token,
      body: { personaId: created.json.persona.id },
    })
    expect(preview.json.systemPromptMode).toBe('none')
    expect(joinedOf(preview.json)).toContain('不要用 Markdown 标题')
  })
})

describe('提示词预览', () => {
  it('完整角色：设定分段、示例对话独立、历史后指令在最后一段 user 之后', async () => {
    const created = await api<{ persona: AiPersona }>('POST', '/ai/personas', {
      token,
      body: { ...v2Payload, inContacts: false },
    })
    const preview = await api<PreviewBody>('POST', '/ai/prompt/preview', {
      token,
      body: { personaId: created.json.persona.id, userInput: '今天好累' },
    })

    const body = preview.json
    const text = joinedOf(body)
    expect(text).toContain('【角色简介】')
    expect(text).toContain('【性格】')
    expect(text).toContain('【当前场景】')
    expect(text).toContain('【说话风格】')
    expect(text).toContain('【行为规则】')
    expect(text).toContain('阿岚: 还没睡？')

    const exampleIndex = body.messages.findIndex((message) => message.content.includes('【示例对话】'))
    expect(exampleIndex).toBeGreaterThan(0)
    // 示例对话独立成条，不和人设混在一条里
    expect(body.messages[exampleIndex]!.content).not.toContain('【角色简介】')

    const postHistoryIndex = body.messages.findIndex((message) => message.content.includes('【补充指令】'))
    expect(postHistoryIndex).toBeGreaterThan(exampleIndex)
    const userIndex = body.messages.findIndex((message) => message.content === '今天好累')
    expect(postHistoryIndex).toBeGreaterThan(userIndex)
    // 变量区统一成【此刻】块放在最后一条 user 里
    expect(body.messages[body.messages.length - 1]!.content).toMatch(/^【此刻】\n时间：/)

    // 创作者备注与标签是元数据，不进上下文
    expect(text).not.toContain('作者备注')
    expect(text).not.toContain('治愈')
  })

  it('replace 模式：角色提示词替换全局提示词', async () => {
    const created = await api<{ persona: AiPersona }>('POST', '/ai/personas', {
      token,
      body: { ...v2Payload, inContacts: false },
    })
    const preview = await api<PreviewBody>('POST', '/ai/prompt/preview', {
      token,
      body: { personaId: created.json.persona.id },
    })

    const text = joinedOf(preview.json)
    expect(preview.json.systemPromptMode).toBe('replace')
    expect(text).toContain('正在对话的人叫「阿岚」')
    expect(text).not.toContain('不要用 Markdown 标题')
    expect(text).toContain('你是小禾，别自称助手。')
    expect(text).toContain('【角色简介】')
  })

  it('{{original}}：全局提示词只出现一次，且落在占位符的位置', async () => {
    const created = await api<{ persona: AiPersona }>('POST', '/ai/personas', {
      token,
      body: {
        name: '占位符角色',
        systemPrompt: '【角色规则开始】\n{{original}}\n【角色规则结束】',
        inContacts: false,
      },
    })
    const preview = await api<PreviewBody>('POST', '/ai/prompt/preview', {
      token,
      body: { personaId: created.json.persona.id },
    })

    const text = joinedOf(preview.json)
    expect(preview.json.systemPromptMode).toBe('placeholder')
    expect(countOf(text, '正在对话的人叫「阿岚」')).toBe(1)
    expect(text.indexOf('正在对话的人叫「阿岚」')).toBeLessThan(text.indexOf('【角色规则开始】'))
    expect(countOf(text, '不要用 Markdown 标题')).toBe(1)
    expect(text.indexOf('【角色规则开始】')).toBeLessThan(text.indexOf('【角色规则结束】'))
  })

  it('草稿优先于已保存的值，可以边改边看', async () => {
    const created = await api<{ persona: AiPersona }>('POST', '/ai/personas', {
      token,
      body: { name: '草稿角色', systemPrompt: '旧的提示词。', inContacts: false },
    })

    const preview = await api<PreviewBody>('POST', '/ai/prompt/preview', {
      token,
      body: {
        personaId: created.json.persona.id,
        persona: { systemPrompt: '新的提示词。', description: '刚写好的简介。' },
      },
    })
    const text = joinedOf(preview.json)
    expect(text).toContain('新的提示词。')
    expect(text).not.toContain('旧的提示词。')
    expect(text).toContain('刚写好的简介。')
  })

  it('不传 personaId 时也能预览一份全新草稿', async () => {
    const preview = await api<PreviewBody>('POST', '/ai/prompt/preview', {
      token,
      body: { persona: { name: '临时角色', description: '只在草稿里的 {{char}}。' } },
    })
    expect(preview.status).toBe(200)
    const text = joinedOf(preview.json)
    expect(text).toContain('只在草稿里的 临时角色。')
    expect(text).toContain('【角色简介】')
  })

  it('别人的角色不能预览', async () => {
    const other = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
      body: {
        username: 'other_prompt_user',
        password: 'pass12345',
        displayName: '别人',
        device: { id: 'dev-other', name: '设备', platform: 'win32', appVersion: '0.1.0' },
      },
    })
    const created = await api<{ persona: AiPersona }>('POST', '/ai/personas', {
      token,
      body: { name: '私有角色', systemPrompt: '私有提示词。', inContacts: false },
    })

    const denied = await api('POST', '/ai/prompt/preview', {
      token: other.json.tokens.accessToken,
      body: { personaId: created.json.persona.id },
    })
    expect(denied.status).toBe(404)
  })
})

describe('开场白与备用开场白', () => {
  it('新建会话可以用指定的备用开场白', async () => {
    const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
      token,
      body: { name: '开场白服务商', baseUrl: 'https://example.com/v1', model: 'm' },
    })
    const persona = await api<{ persona: AiPersona }>('POST', '/ai/personas', {
      token,
      body: {
        name: '开场白角色',
        systemPrompt: '你是朋友。',
        greeting: '第一句。',
        alternateGreetings: ['第二句。'],
        inContacts: false,
        providerId: provider.json.provider.id,
      },
    })

    const conv = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
      token,
      body: {
        personaId: persona.json.persona.id,
        providerId: provider.json.provider.id,
        greetingIndex: 1,
      },
    })
    const messages = await api<{ messages: Array<{ content: string; senderType: string }> }>(
      'GET',
      `/conversations/${conv.json.conversation.id}/messages?limit=10`,
      { token },
    )
    const opener = messages.json.messages.filter((message) => message.senderType === 'ai')
    expect(opener).toHaveLength(1)
    expect(opener[0]!.content).toBe('第二句。')
  })
})

describe('角色卡导入再导出', () => {
  it('cardRaw 原样保存，导出时能还原未建模字段', async () => {
    const original = {
      spec: 'chara_card_v2',
      spec_version: '2.0',
      data: {
        name: '小禾',
        description: '你叫小禾。',
        creator: 'someone',
        character_version: '1.2',
        extensions: { talkativeness: '0.4' },
      },
    }
    const created = await api<{ persona: AiPersona }>('POST', '/ai/personas', {
      token,
      body: {
        name: '小禾',
        systemPrompt: '',
        description: '你叫小禾。',
        cardSpec: 'sillytavern_v2',
        cardRaw: JSON.stringify(original),
        inContacts: false,
      },
    })

    const fetched = await api<{ personas: AiPersona[] }>('GET', '/ai/personas', { token })
    const persona = fetched.json.personas.find((item) => item.id === created.json.persona.id)!
    const exported = buildCharacterCardV2({
      name: persona.name,
      description: persona.description,
      personality: persona.personality,
      scenario: persona.scenario,
      firstMes: persona.greeting,
      mesExample: persona.exampleMessages,
      systemPrompt: persona.systemPrompt,
      postHistoryInstructions: persona.postHistoryInstructions,
      creatorNotes: persona.creatorNotes,
      tags: persona.tags,
      alternateGreetings: persona.alternateGreetings,
      cardRaw: persona.cardRaw,
    })

    expect(exported.data.description).toBe('你叫小禾。')
    // 未建模字段从 cardRaw 还原
    expect(exported.data.creator).toBe('someone')
    expect(exported.data.character_version).toBe('1.2')
    expect(exported.data.extensions).toEqual({ talkativeness: '0.4' })
  })
})
