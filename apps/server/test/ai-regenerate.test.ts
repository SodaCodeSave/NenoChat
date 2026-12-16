import { testDatabaseUrl } from './helpers/pg'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-airegen-'))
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
let conversationId = ''

/** 上游收到的 prompt，用来确认重生成复用同一句用户输入、没有多落一条 */
const capturedPrompts: Array<Array<{ role: string; content: string }>> = []

function device(id: string) {
  return { id, name: `设备-${id}`, platform: 'win32', appVersion: '0.1.0' }
}

async function api<T = any>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  body?: unknown,
): Promise<{ status: number; json: T }> {
  const res = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  })
  return { status: res.statusCode, json: res.json() as T }
}

interface PageMessage {
  id: string
  senderType: string
  content: string
  aiGenerationId?: string | null
  replacedAt?: number | null
  branchKey?: string | null
}

async function pageMessages(): Promise<PageMessage[]> {
  const page = await api<{ messages: PageMessage[] }>(
    'GET',
    `/conversations/${conversationId}/messages?limit=50`,
  )
  return page.json.messages
}

beforeAll(async () => {
  upstream = createServer((req, res) => {
    if (!req.url?.endsWith('/chat/completions')) {
      res.writeHead(404).end()
      return
    }
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      try {
        const body = JSON.parse(raw) as { messages: Array<{ role: string; content: string }> }
        capturedPrompts.push(body.messages)
      } catch {
        /* 上游报文体不合法时忽略 */
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [{ message: { content: '这是我这一版的回答。' } }],
          usage: { prompt_tokens: 10, completion_tokens: 6 },
        }),
      )
    })
  })

  await new Promise<void>((resolve) => {
    upstream.listen(0, '127.0.0.1', () => {
      upstreamPort = (upstream.address() as { port: number }).port
      resolve()
    })
  })

  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    username: 'regenerate_user',
    password: 'pass12345',
    displayName: '重生成用户',
    device: device('dev-regen'),
  })
  if (!reg.json?.tokens) throw new Error(`注册失败: ${JSON.stringify(reg.json)}`)
  token = reg.json.tokens.accessToken

  const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
    name: '本地假上游',
    baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
    model: 'test-model',
    apiKey: 'sk-test',
    keyLocation: 'server',
  })

  await api('POST', '/ai/personas', {
    name: '小禾',
    systemPrompt: '你是朋友。',
    providerId: provider.json.provider.id,
  })

  const list = await api<{ conversations: Array<{ id: string; type: string }> }>('GET', '/conversations')
  conversationId = list.json.conversations.find((item) => item.type === 'ai')!.id
})

afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 200))
  await app.close()
  const { closeDb } = await import('../src/db')
  closeDb()
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
  rmSync(dataDir, { recursive: true, force: true })
})

describe('重新生成一条回复', () => {
  let firstReplyId = ''
  let secondReplyId = ''
  const userText = '说说你今天干了什么'

  it('先跑一轮普通回复', async () => {
    await api('POST', '/messages', {
      conversationId,
      clientNonce: 'regen-user-1',
      type: 'text',
      content: userText,
    })
    const generated = await api('POST', '/ai/generations', {
      conversationId,
      content: userText,
      clientNonce: 'regen-reply-1',
    })
    expect(generated.status).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 250))

    const replies = (await pageMessages()).filter((message) => message.senderType === 'ai')
    expect(replies).toHaveLength(1)
    firstReplyId = replies[0]!.id
  })

  it('重生成不新增用户消息，旧回复退场、新回复接上', async () => {
    const usersBefore = (await pageMessages()).filter((message) => message.senderType === 'user')
    const generated = await api('POST', '/ai/generations', {
      conversationId,
      content: '',
      clientNonce: 'regen-reply-2',
      mode: 'regenerate',
      regenerateMessageId: firstReplyId,
    })
    expect(generated.status).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 250))

    const messages = await pageMessages()
    const usersAfter = messages.filter((message) => message.senderType === 'user')
    expect(usersAfter).toHaveLength(usersBefore.length)

    const replies = messages.filter((message) => message.senderType === 'ai')
    expect(replies).toHaveLength(1)
    expect(replies[0]!.id).not.toBe(firstReplyId)
    secondReplyId = replies[0]!.id
  })

  it('重生成的提示词沿用同一句用户输入，且看不到自己的旧版本', async () => {
    const prompt = capturedPrompts[capturedPrompts.length - 1] ?? []
    const userTurns = prompt.filter((message) => message.role === 'user' && message.content === userText)
    expect(userTurns).toHaveLength(1)
    const assistantTurns = prompt.filter((message) => message.role === 'assistant')
    expect(assistantTurns).toHaveLength(0)
  })

  it('同槽位的两条回复都能查到，当前生效的是新那条', async () => {
    const result = await api<{ branches: Array<{ id: string }>; activeId: string }>(
      'GET',
      `/messages/${secondReplyId}/branches`,
    )
    expect(result.status).toBe(200)
    expect(result.json.branches.map((item) => item.id)).toEqual([firstReplyId, secondReplyId])
    expect(result.json.activeId).toBe(secondReplyId)
  })

  it('切回旧版本后聊天记录里换回旧内容', async () => {
    const activated = await api('POST', `/messages/${firstReplyId}/branches/activate`)
    expect(activated.status).toBe(200)

    const replies = (await pageMessages()).filter((message) => message.senderType === 'ai')
    expect(replies).toHaveLength(1)
    expect(replies[0]!.id).toBe(firstReplyId)

    // 切回去，后面的用例还按新版本断言
    await api('POST', `/messages/${secondReplyId}/branches/activate`)
    const restored = (await pageMessages()).filter((message) => message.senderType === 'ai')
    expect(restored[0]!.id).toBe(secondReplyId)
  })
})

describe('接着上一条往下写', () => {
  it('不新增用户消息，也不多出来一条用户提问', async () => {
    const before = await pageMessages()
    const usersBefore = before.filter((message) => message.senderType === 'user').length

    const written = await api('POST', '/ai/generations', {
      conversationId,
      content: '（接着写）',
      clientNonce: 'continue-1',
      mode: 'continue',
    })
    expect(written.status).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 250))

    const after = await pageMessages()
    expect(after.filter((message) => message.senderType === 'user')).toHaveLength(usersBefore)
    expect(after.filter((message) => message.senderType === 'ai').length).toBeGreaterThan(
      before.filter((message) => message.senderType === 'ai').length,
    )
  })

  it('续写指令只作为本轮输入，历史里没有多出这条消息', async () => {
    const prompt = capturedPrompts[capturedPrompts.length - 1] ?? []
    const continueTurns = prompt.filter(
      (message) => message.role === 'user' && message.content === '（接着写）',
    )
    expect(continueTurns).toHaveLength(1)
  })
})

describe('不合法请求', () => {
  it('拿用户消息当重生成目标会被拒绝', async () => {
    const userMessage = (await pageMessages()).find((message) => message.senderType === 'user')!
    const result = await api('POST', '/ai/generations', {
      conversationId,
      content: '',
      clientNonce: 'regen-invalid',
      mode: 'regenerate',
      regenerateMessageId: userMessage.id,
    })
    expect(result.status).toBeGreaterThanOrEqual(400)
  })

  it('缺少 regenerateMessageId 时报错，不会静默当成普通一轮', async () => {
    const result = await api('POST', '/ai/generations', {
      conversationId,
      content: '随便说说',
      clientNonce: 'regen-missing',
      mode: 'regenerate',
    })
    expect(result.status).toBeGreaterThanOrEqual(400)
  })
})


describe('编辑与删除后的 AI 上下文', () => {
  it('本人可编辑自己的消息和 AI 回复，后续模型读取编辑后的内容并排除删除的内容', async () => {
    const sent = await api('POST', '/messages', {
      conversationId, clientNonce: 'edit-context-user', type: 'text', content: '原始用户文本 unique-old',
    })
    expect(sent.status).toBe(200)
    const userId = sent.json.message.id
    const aiMessage = (await pageMessages()).filter((m) => m.senderType === 'ai').at(-1)!
    const userEdit = await api('PATCH', `/messages/${userId}`, { content: '修改后的用户文本 unique-edited' })
    const aiEdit = await api('PATCH', `/messages/${aiMessage.id}`, { content: '修改后的 AI 文本 unique-ai-edit' })
    expect(userEdit.status).toBe(200)
    expect(aiEdit.status).toBe(200)
    const generated = await api('POST', '/ai/generations', {
      conversationId, content: '请继续编辑验证', clientNonce: 'edit-context-generation',
    })
    expect(generated.status).toBe(200)
    let prompt = JSON.stringify(capturedPrompts.at(-1))
    expect(prompt).toContain('修改后的用户文本 unique-edited')
    expect(prompt).toContain('修改后的 AI 文本 unique-ai-edit')
    expect(prompt).not.toContain('原始用户文本 unique-old')

    expect((await api('POST', `/conversations/${conversationId}/messages/delete`, { messageIds: [userId, aiMessage.id] })).status).toBe(200)
    expect((await api('PATCH', `/messages/${aiMessage.id}`, { content: '不应成功' })).status).toBe(404)
    const next = await api('POST', '/ai/generations', {
      conversationId, content: '请继续删除验证', clientNonce: 'delete-context-generation',
    })
    expect(next.status).toBe(200)
    prompt = JSON.stringify(capturedPrompts.at(-1))
    expect(prompt).not.toContain('修改后的用户文本 unique-edited')
    expect(prompt).not.toContain('修改后的 AI 文本 unique-ai-edit')
  })
})
