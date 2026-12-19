import { testDatabaseUrl } from './helpers/pg'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-aidedupe-'))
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
let forcedFailure = false
let streamReady = false
let holdStream = false
let upstreamAborted = false


/** 收集上游收到的 prompt，用来断言当前输入只出现一次 */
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
        const body = JSON.parse(raw) as { messages: Array<{ role: string; content: string }>; stream?: boolean }
        capturedPrompts.push(body.messages)
        const latest = body.messages.slice().reverse().find((message) => message.role === 'user')?.content
        if (forcedFailure && latest === '只重试 AI，不重发原文') {
          res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"mock failed"}')
          return
        }
        if (holdStream && body.stream && latest?.includes('停止实测')) {
          res.on('close', () => { upstreamAborted = !res.writableEnded })
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.write('data: {"choices":[{"delta":{"content":"已经生成的半句话"}}]}\n\n')
          streamReady = true
          return
        }
      } catch {
        /* 上游报文体不合法时忽略 */
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [{ message: { content: '好呀，我在。' } }],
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
    username: 'dedupe_user',
    password: 'pass12345',
    displayName: '去重用户',
    device: device('dev-dedupe'),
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

  const made = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
    name: '小禾',
    systemPrompt: '你是朋友。',
    providerId: provider.json.provider.id,
  })

  const list = await api<{ conversations: Array<{ id: string; type: string; aiPersonaId?: string }> }>('GET', '/conversations')
  conversationId = list.json.conversations.find((item) => item.type === 'ai' && item.aiPersonaId === made.json.persona.id)!.id
})

afterAll(async () => {
  // 生成接口用 setTimeout 投递分条，等它们落库后再关库
  await new Promise((resolve) => setTimeout(resolve, 200))
  await app.close()
  const { closeDb } = await import('../src/db')
  closeDb()
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
  rmSync(dataDir, { recursive: true, force: true })
})

describe('普通场景的一次性场外说明', () => {
  it('只供本轮上游使用，不新发消息，不进入后续对话或记忆', async () => {
    const route = '/ai/generations/scene-note'
    const query = `${route}?conversationId=${conversationId}`
    expect((await api('GET', query)).status).toBe(400)
    expect((await api('PATCH', '/settings', { roleplayEnabled: true })).status).toBe(200)
    const mode = `/ai/conversations/${conversationId}/mode`
    expect((await api('PATCH', mode, { chatMode: 'roleplay' })).status).toBe(200)
    expect((await api('GET', query)).json).toEqual({ supported: true })

    const nonce = 'ooc-next-only'
    const content = '我把茶端上桌。'
    const sceneNote = '这个唯一场外词不要写入历史：OOC-TEMP-茶泡'
    const sent = await api<{ message: { id: string } }>('POST', '/messages', {
      conversationId, clientNonce: nonce, type: 'text', content,
    })
    expect(sent.status).toBe(200)
    const body = { conversationId, content, clientNonce: nonce, retryUserMessageId: sent.json.message.id, sceneNote }
    const before = capturedPrompts.length
    expect((await api('POST', route, { ...body, sceneNote: ' '.repeat(5) })).status).toBe(400)
    expect((await api('POST', route, { ...body, sceneNote: '大'.repeat(1001) })).status).toBe(400)
    expect((await api('POST', route, body)).status).toBe(200)
    const prompt = capturedPrompts[before] ?? []
    expect(prompt.flatMap((message) => typeof message.content === 'string' ? [message.content] : []).join('\n')).toContain(sceneNote)
    expect((await api('POST', route, body)).status).toBe(200)
    expect(capturedPrompts).toHaveLength(before + 1)

    const nextText = '今天的茶真香。'
    expect((await api('POST', '/ai/generations', {
      conversationId, clientNonce: 'ooc-follow-up', content: nextText,
    })).status).toBe(200)
    expect(JSON.stringify(capturedPrompts.at(-1))).not.toContain(sceneNote)
    const history = await api<{ messages: Array<{ senderType: string; content: string }> }>(
      'GET', `/conversations/${conversationId}/messages?limit=50`,
    )
    expect(JSON.stringify(history.json)).not.toContain(sceneNote)
    expect(history.json.messages.filter((item) => item.senderType === 'user' && item.content === content)).toHaveLength(1)
    expect((await api('PATCH', mode, { chatMode: 'daily' })).status).toBe(200)
  })
})

describe('AI 用户消息不会被写三遍', () => {
  it('客户端已发送 + 生成接口 nonce 不一致时，历史里仍只有一条', async () => {
    const content = '今天有点累，想聊聊'

    // 客户端正常发送（nonce A）
    const sent = await api<{ message: { id: string } }>('POST', '/messages', {
      conversationId,
      clientNonce: 'dedupe-nonce-a',
      type: 'text',
      content,
    })
    expect(sent.status).toBe(200)

    // 模拟旧客户端：生成时用了另一个 nonce（B），服务端按内容兜底去重
    const generated = await api('POST', '/ai/generations', {
      conversationId,
      content,
      clientNonce: 'dedupe-nonce-b',
      providerId: undefined,
    })
    expect(generated.status).toBe(200)

    const page = await api<{ messages: Array<{ senderType: string; content: string }> }>(
      'GET',
      `/conversations/${conversationId}/messages?limit=50`,
    )
    const sameContent = page.json.messages.filter(
      (message) => message.senderType === 'user' && message.content === content,
    )
    expect(sameContent).toHaveLength(1)
  })

  it('上游 prompt 里当前输入只出现一次', async () => {
    const content = '再说一句试试'

    await api('POST', '/messages', {
      conversationId,
      clientNonce: 'dedupe-nonce-c',
      type: 'text',
      content,
    })
    await api('POST', '/ai/generations', {
      conversationId,
      content,
      clientNonce: 'dedupe-nonce-c',
    })

    // 取最后一次上游调用
    const prompt = capturedPrompts[capturedPrompts.length - 1] ?? []
    const userTurns = prompt.filter((message) => message.role === 'user' && message.content === content)
    expect(userTurns).toHaveLength(1)
  })
})

describe('同一轮生成不会被跑第二遍', () => {
  it('同 nonce 重复请求只产出一份回复，且第二次直接复用已有生成', async () => {
    const content = '退到后台再回来，别回两遍'
    const nonce = 'dedupe-generation-once'

    await api('POST', '/messages', {
      conversationId,
      clientNonce: nonce,
      type: 'text',
      content,
    })

    const before = capturedPrompts.length
    const first = await api<{ generation: { generationId: string } }>('POST', '/ai/generations', {
      conversationId,
      content,
      clientNonce: nonce,
    })
    expect(first.status).toBe(200)

    // 客户端回执丢了、浏览器把 POST 又发了一次：服务端必须认幂等键，不能再跑一轮
    const second = await api<{ generation: { generationId: string } }>('POST', '/ai/generations', {
      conversationId,
      content,
      clientNonce: nonce,
    })
    expect(second.status).toBe(200)
    expect(second.json.generation.generationId).toBe(first.json.generation.generationId)

    // 上游只被调用一次：分段投递是 setTimeout，等它落库后再数
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(capturedPrompts.length - before).toBe(1)

    const page = await api<{ messages: Array<{ senderType: string; aiGenerationId?: string | null }> }>(
      'GET',
      `/conversations/${conversationId}/messages?limit=50`,
    )
    const replies = page.json.messages.filter(
      (message) => message.senderType === 'ai' && message.aiGenerationId === first.json.generation.generationId,
    )
    expect(replies.length).toBeGreaterThan(0)
    expect(replies.length).toBeLessThanOrEqual(1)
  })

  it('按幂等键能回查生成记录，查不到时返回 null', async () => {
    const found = await api<{ generation: { id: string } | null }>(
      'GET',
      `/ai/generations/lookup?conversationId=${conversationId}&clientNonce=dedupe-generation-once`,
    )
    expect(found.status).toBe(200)
    expect(found.json.generation?.id).toBeTruthy()

    const missing = await api<{ generation: unknown }>(
      'GET',
      `/ai/generations/lookup?conversationId=${conversationId}&clientNonce=never-sent`,
    )
    expect(missing.status).toBe(200)
    expect(missing.json.generation).toBeNull()
  })
})


describe('单独重试或停止 AI 回复', () => {
  it('重试只沿用原消息；成功后拒绝另一设备重试同一条或更早的输入', async () => {
    const content = '只重试 AI，不重发原文'
    const clientNonce = 'reply-retry-original'
    const original = await api<{ message: { id: string } }>('POST', '/messages', {
      conversationId, clientNonce, type: 'text', content,
    })
    expect(original.status).toBe(200)
    forcedFailure = true
    try {
      const failed = await api('POST', '/ai/generations', { conversationId, clientNonce, content })
      expect(failed.status).toBeGreaterThanOrEqual(400)
    } finally {
      forcedFailure = false
    }
    const retry = {
      conversationId, clientNonce: 'reply-retry-new-generation', content: '',
      retryUserMessageId: original.json.message.id,
    }
    const result = await api('POST', '/ai/generations/retry', retry)
    expect(result.status).toBe(200)
    expect((await api('POST', '/ai/generations/retry', retry)).status).toBe(200)
    expect((await api('POST', '/ai/generations/retry', {
      ...retry, clientNonce: 'reply-retry-second-device',
    })).status).toBe(400)
    const page = await api<{ messages: Array<{ senderType: string; content: string }> }>(
      'GET', `/conversations/${conversationId}/messages?limit=100`,
    )
    expect(page.json.messages.filter((m) => m.senderType === 'user' && m.content === content)).toHaveLength(1)
    expect(capturedPrompts.at(-1)?.filter((m) => m.role === 'user' && m.content === content)).toHaveLength(1)
    await api('POST', '/messages', {
      conversationId, clientNonce: 'reply-newer-message', type: 'text', content: '另一条更新消息',
    })
    expect((await api('POST', '/ai/generations/retry', {
      ...retry, clientNonce: 'reply-retry-obsolete',
    })).status).toBe(400)
  })

  it('确认会话所有权、实际中止上游请求，半截回复成为一条正式消息', async () => {
    const content = '停止实测'
    const clientNonce = 'reply-actually-cancel'
    const cancel = () => api<{ ok: boolean }>('POST', '/ai/generations/cancel', { conversationId, clientNonce })
    const ownerToken = token
    token = ''
    const outsider = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
      username: 'outsider_ai_cancel', password: 'pass12345',
      displayName: '其他人', device: device('dev-outsider-cancel'),
    })
    token = ownerToken
    await api('POST', '/messages', { conversationId, clientNonce, type: 'text', content })
    let earlyResult: unknown
    expect((await api('PATCH', '/ai/settings', { streamEnabled: true })).status).toBe(200)
    holdStream = true
    const generation = api('POST', '/ai/generations', { conversationId, clientNonce, content })
      .then((result) => {
        if (!streamReady) earlyResult = result
        return result
      })
    try {
      await expect.poll(() => (streamReady ? true : earlyResult), { timeout: 4_000 }).toBe(true)
      token = outsider.json.tokens.accessToken
      try {
        expect((await cancel()).status).toBe(403)
      } finally {
        token = ownerToken
      }
      // 留给流式缓冲一个发送周期；上游仍保持打开，没有 [DONE]。
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect((await cancel()).json.ok).toBe(true)
      expect((await generation).status).toBe(200)
      await expect.poll(() => upstreamAborted).toBe(true)
      const result = await api<{ generation: { status: string; messageIds: string[] } }>(
        'GET', `/ai/generations/lookup?conversationId=${conversationId}&clientNonce=${clientNonce}`,
      )
      expect(result.json.generation.status).toBe('cancelled')
      expect(result.json.generation.messageIds).toHaveLength(1)
      const page = await api<{ messages: Array<{ content: string }> }>(
        'GET', `/conversations/${conversationId}/messages?limit=100`,
      )
      expect(page.json.messages.filter((m) => m.content === '已经生成的半句话')).toHaveLength(1)
    } finally {
      await cancel()
      await generation
    }
  })
})
