import { testDatabaseUrl } from './helpers/pg'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AiPersona } from '@nenochat/shared'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-persona-upgrade-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''
let fake: FakeUpstream

interface FakeUpstream {
  baseUrl: string
  requests: Array<{ body: { model?: string; messages?: Array<{ role: string; content: string }> } }>
  close: () => Promise<void>
}

/** 本地假上游：OpenAI 兼容的 /chat/completions，返回一段带代码块的 JSON */
async function startFakeUpstream(content: string): Promise<FakeUpstream> {
  const requests: FakeUpstream['requests'] = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      requests.push({ body: JSON.parse(raw || '{}') as FakeUpstream['requests'][number]['body'] })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content } }],
          usage: { prompt_tokens: 12, completion_tokens: 34 },
        }),
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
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

async function register(username: string, displayName: string): Promise<string> {
  const res = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: {
      username,
      password: 'pass12345',
      displayName,
      device: { id: `dev-${username}`, name: '设备', platform: 'win32', appVersion: '0.1.0' },
    },
  })
  return res.json.tokens.accessToken
}

const UPGRADE_REPLY = `整理好了：
\`\`\`json
{
  "description": "你叫小禾，住在旧书店楼上，白天修书晚上看店。",
  "personality": "慢热、话少、爱观察。",
  "scenario": "深夜的书店，只剩你们两个。",
  "systemPrompt": "说话要短，别用书面语，不主动打听隐私。",
  "speechStyle": "短句，偶尔只回一个「嗯」。",
  "behaviorRules": "不主动问对方的私事。\\n不假装知道不知道的事。",
  "postHistoryInstructions": "保持克制，最多两句话。",
  "exampleMessages": "",
  "notes": "角色卡里没有对话示例，exampleMessages 留空。"
}
\`\`\``

beforeAll(async () => {
  fake = await startFakeUpstream(UPGRADE_REPLY)
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()
  token = await register('upgrade_user', '阿岚')
})

afterAll(async () => {
  await app.close()
  await fake.close()
  const { closeDb } = await import('../src/db')
  closeDb()
  try {
    rmSync(dataDir, { recursive: true, force: true })
  } catch {
    /* 忽略 */
  }
})

async function createLegacyPersona(): Promise<{ persona: AiPersona; providerId: string }> {
  const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
    token,
    body: { name: '迁移用服务商', baseUrl: fake.baseUrl, model: 'fake-model' },
  })
  const persona = await api<{ persona: AiPersona }>('POST', '/ai/personas', {
    token,
    body: {
      name: '小禾',
      systemPrompt: '你是小禾，说话要短。',
      card: '你叫小禾，住在旧书店楼上。\n<START>\n{{user}}: 还没睡？\n{{char}}: 嗯，在整理书。',
      inContacts: false,
      providerId: provider.json.provider.id,
    },
  })
  return { persona: persona.json.persona, providerId: provider.json.provider.id }
}

describe('旧版角色内容 AI 迁移', () => {
  it('把原文拆成结构化草稿，不写库', async () => {
    const { persona } = await createLegacyPersona()
    const before = fake.requests.length

    const res = await api<{
      draft: Record<string, string>
      notes: string
      model: string
    }>('POST', '/ai/prompt/upgrade', { token, body: { personaId: persona.id } })

    expect(res.status).toBe(200)
    expect(res.json.draft.description).toContain('旧书店楼上')
    expect(res.json.draft.personality).toBe('慢热、话少、爱观察。')
    expect(res.json.draft.scenario).toContain('深夜的书店')
    expect(res.json.draft.speechStyle).toContain('短句')
    expect(res.json.draft.behaviorRules).toContain('不主动问对方的私事')
    expect(res.json.draft.postHistoryInstructions).toBe('保持克制，最多两句话。')
    // 原文里没有对话示例，模型被要求留空
    expect(res.json.draft.exampleMessages).toBe('')
    expect(res.json.draft.promptFormat).toBe('structured')
    expect(res.json.notes).toContain('exampleMessages')
    expect(res.json.model).toBe('fake-model')

    // 原文确实被送到模型，且提示词要求严格 JSON
    expect(fake.requests.length).toBe(before + 1)
    const sent = fake.requests[fake.requests.length - 1]!.body
    const joined = (sent.messages ?? []).map((message) => message.content).join('\n')
    expect(joined).toContain('【旧版角色卡】')
    expect(joined).toContain('旧书店楼上')
    expect(joined).toContain('输出严格 JSON')
    expect(sent.model).toBe('fake-model')

    // 库里一个字都没改
    const fetched = await api<{ personas: AiPersona[] }>('GET', '/ai/personas', { token })
    const saved = fetched.json.personas.find((item) => item.id === persona.id)!
    expect(saved.description).toBeNull()
    expect(saved.card).toContain('旧书店楼上')
    expect(saved.promptFormat).toBeNull()
  })

  it('迁移结果保存后，提示词切换到结构化设定，角色卡原文留着但不注入', async () => {
    const { persona } = await createLegacyPersona()
    const upgraded = await api<{ draft: Record<string, string> }>('POST', '/ai/prompt/upgrade', {
      token,
      body: { personaId: persona.id },
    })

    const saved = await api<{ persona: AiPersona }>('PATCH', `/ai/personas/${persona.id}`, {
      token,
      body: upgraded.json.draft,
    })
    expect(saved.json.persona.promptFormat).toBe('structured')
    expect(saved.json.persona.description).toContain('旧书店楼上')
    // 角色卡原文还在，只是不参与注入
    expect(saved.json.persona.card).toContain('旧书店楼上')

    const preview = await api<{ messages: Array<{ content: string }> }>('POST', '/ai/prompt/preview', {
      token,
      body: { personaId: persona.id },
    })
    const text = preview.json.messages.map((message) => message.content).join('\n')
    expect(text).toContain('【角色简介】')
    expect(text).toContain('【性格】')
    expect(text).toContain('【当前场景】')
    expect(text).toContain('【说话风格】')
    expect(text).not.toContain('【角色卡】')
  })

  it('切回旧版格式后，重新用角色卡原文', async () => {
    const { persona } = await createLegacyPersona()
    const upgraded = await api<{ draft: Record<string, string> }>('POST', '/ai/prompt/upgrade', {
      token,
      body: { personaId: persona.id },
    })
    await api('PATCH', `/ai/personas/${persona.id}`, { token, body: upgraded.json.draft })

    const back = await api<{ persona: AiPersona }>('PATCH', `/ai/personas/${persona.id}`, {
      token,
      body: { promptFormat: 'legacy' },
    })
    expect(back.json.persona.promptFormat).toBe('legacy')
    // 结构化字段不丢
    expect(back.json.persona.personality).toBe('慢热、话少、爱观察。')

    const preview = await api<{ messages: Array<{ content: string }> }>('POST', '/ai/prompt/preview', {
      token,
      body: { personaId: persona.id },
    })
    const text = preview.json.messages.map((message) => message.content).join('\n')
    expect(text).toContain('【角色卡】')
    expect(text).not.toContain('【角色简介】')
  })

  it('没有旧版内容时不发起调用，直接提示', async () => {
    const empty = await api<{ persona: AiPersona }>('POST', '/ai/personas', {
      token,
      body: { name: '空角色', systemPrompt: '', inContacts: false },
    })
    const before = fake.requests.length

    const res = await api<{ error: { code: string; message: string } }>('POST', '/ai/prompt/upgrade', {
      token,
      body: { personaId: empty.json.persona.id },
    })
    expect(res.status).toBe(400)
    expect(res.json.error.code).toBe('VALIDATION')
    expect(fake.requests.length).toBe(before)
  })

  it('没配服务商时给出明确提示，而不是静默失败', async () => {
    const lonelyToken = await register('upgrade_no_provider', '没有服务商')
    const persona = await api<{ persona: AiPersona }>('POST', '/ai/personas', {
      token: lonelyToken,
      body: { name: '无服务商角色', systemPrompt: '你是朋友。', card: '住在旧书店楼上。', inContacts: false },
    })

    const res = await api<{ error: { code: string; message: string } }>('POST', '/ai/prompt/upgrade', {
      token: lonelyToken,
      body: { personaId: persona.json.persona.id },
    })
    expect(res.status).toBe(400)
    expect(res.json.error.message).toContain('AI 服务商')
  })

  it('别人的角色不能迁移', async () => {
    const { persona } = await createLegacyPersona()
    const otherToken = await register('upgrade_intruder', '路人')

    const res = await api('POST', '/ai/prompt/upgrade', {
      token: otherToken,
      body: { personaId: persona.id },
    })
    expect(res.status).toBe(404)
  })
})
