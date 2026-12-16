import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { type AiMemoryItem, type AiTurnMemory, type Message } from '@nenochat/shared'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { testDatabaseUrl } from './helpers/pg'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-turn-memory-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let ownerToken: string
let otherToken: string
let providerId: string
let upstreamMessages: unknown
const upstream = createServer(async (request, response) => {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString())
  upstreamMessages = body.messages
  const content = '已收到这轮问题。'
  if (body.stream) {
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`)
  } else {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ choices: [{ message: { content } }] }))
  }
})

async function request<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  token?: string,
  body?: object,
) {
  const res = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    payload: body,
  })
  return { status: res.statusCode, data: res.json<T>() }
}

async function ok<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  token?: string,
  body?: object,
): Promise<T> {
  const { status, data } = await request<T>(method, url, token, body)
  expect(status, JSON.stringify(data)).toBe(200)
  return data
}

async function register(username: string) {
  const { tokens } = await ok<{ tokens: { accessToken: string } }>('POST', '/auth/register', undefined, {
    username,
    password: 'pass12345',
    displayName: username,
    device: { id: `device-${username}`, name: 'test', platform: 'win32', appVersion: '0.1.0' },
  })
  return tokens.accessToken
}

beforeAll(async () => {
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const address = upstream.address()
  if (!address || typeof address === 'string') throw new Error('测试模型地址不可用')
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()
  ownerToken = await register('turn_owner')
  otherToken = await register('turn_other')
  const { provider } = await ok<{ provider: { id: string } }>('POST', '/ai/providers', ownerToken, {
    name: '测试模型',
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    model: 'test-model',
  })
  providerId = provider.id
})

afterAll(async () => {
  await app?.close()
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
  const { closeDb } = await import('../src/db')
  await closeDb()
  rmSync(dataDir, { recursive: true, force: true })
})

async function createConversation(name: string) {
  const { persona } = await ok<{ persona: { id: string } }>('POST', '/ai/personas', ownerToken, {
    name,
    systemPrompt: '你是朋友。',
    greeting: '早上好！',
  })
  const { conversation } = await ok<{ conversation: { id: string } }>('POST', '/ai/conversations', ownerToken, {
    personaId: persona.id,
    providerId,
  })
  return conversation.id
}

function memoryUrl(conversationId: string, messageId: string) {
  return `/ai/conversations/${conversationId}/messages/${messageId}/memory`
}

async function messages(conversationId: string) {
  const { messages } = await ok<{ messages: Message[] }>('GET', `/conversations/${conversationId}/messages`, ownerToken)
  return messages
}

async function generate(conversationId: string, clientNonce: string, patch = {}) {
  const { generation } = await ok<{ generation: { generationId: string } }>('POST', '/ai/generations', ownerToken, {
    conversationId,
    content: '今天喝什么？',
    clientNonce,
    ...patch,
  })
  return await vi.waitFor(async () => {
    const reply = (await messages(conversationId)).find((item) => item.aiGenerationId === generation.generationId)
    if (!reply) throw new Error('等待 AI 回复')
    return reply
  })
}

it('通过真实生成和消息入口精确记录预算内条目，隔离用户、会话和消息', async () => {
  const conversationId = await createConversation('记忆角色')
  const otherConversationId = await createConversation('另一角色')
  const memory = `/ai/conversations/${conversationId}/memory`
  const otherMemory = `/ai/conversations/${otherConversationId}/memory`
  const included = '爱喝不加糖的拿铁'
  const truncated = '预算外的长记忆'.repeat(35)
  const privateToOtherConversation = '另一个会话的私有条目'
  const privateToOtherPersona = '另一个角色的私有条目'
  await ok('POST', memory, ownerToken, {
    items: [
      { scope: 'conversation', content: included, importance: 1 },
      { scope: 'persona', content: truncated, importance: 0.8 },
    ],
  })
  await ok('POST', otherMemory, ownerToken, {
    items: [
      { scope: 'conversation', content: privateToOtherConversation, importance: 1 },
      { scope: 'persona', content: privateToOtherPersona, importance: 1 },
    ],
  })
  const { items } = await ok<{ items: AiMemoryItem[] }>('GET', memory, ownerToken)
  const includedId = items.find((item) => item.content === included)!.id

  await ok('PATCH', '/ai/settings', ownerToken, {
    streamEnabled: false,
    segmentEnabled: false,
    contextLimits: { memoryTokens: 100 },
  })
  const reply = await generate(conversationId, 'with-memory')
  const requestJson = JSON.stringify(upstreamMessages)
  expect(requestJson).toContain(included)
  expect(requestJson).not.toContain('预算外的长记忆')
  expect(requestJson).not.toContain(privateToOtherConversation)
  expect(requestJson).not.toContain(privateToOtherPersona)

  const url = memoryUrl(conversationId, reply.id)
  const { getDb, one, run } = await import('../src/db')
  expect(await one(getDb(), 'SELECT memory_item_ids FROM ai_generations WHERE id = ?', [reply.aiGenerationId]))
    .toEqual({ memory_item_ids: [includedId] })
  expect(await ok<AiTurnMemory>('GET', url, ownerToken)).toMatchObject({
    status: 'used',
    items: [{ id: includedId, content: included }],
    hasUnavailableItems: false,
  })
  expect((await request('GET', url)).status).toBe(401)
  expect((await request('GET', url, otherToken)).status).toBe(403)
  expect((await request('GET', memoryUrl(otherConversationId, reply.id), ownerToken)).status).toBe(404)

  const userMessage = (await messages(conversationId)).find((item) => item.senderType === 'user')!
  expect((await request('GET', memoryUrl(conversationId, userMessage.id), ownerToken)).status).toBe(404)

  // 客户端旧版追加入口能自行提供展示用 generationId，不能为这条消息建立可信关联。
  const { message: forged } = await ok<{ message: Message }>('POST', `/ai/conversations/${conversationId}/messages`, ownerToken, {
    generationId: reply.aiGenerationId!,
    index: 8,
    content: '客户端追加的回复',
  })
  expect(await ok('GET', memoryUrl(conversationId, forged.id), ownerToken)).toEqual({ status: 'unrecorded' })
  const greeting = (await messages(conversationId)).find((item) => item.content === '早上好！')!
  expect(await ok('GET', memoryUrl(conversationId, greeting.id), ownerToken)).toEqual({ status: 'unrecorded' })

  // 旧引用也必须按当前作用域解析，不能因已有 ID 就读到另一个会话中的内容。
  await run(getDb(), 'UPDATE ai_memory_items SET scope_id = ? WHERE id = ?', [otherConversationId, includedId])
  expect(await ok('GET', url, ownerToken)).toEqual({ status: 'used', items: [], hasUnavailableItems: true })
  await run(getDb(), 'UPDATE ai_memory_items SET scope_id = ? WHERE id = ?', [conversationId, includedId])

  await ok('PATCH', `${memory}/items/${includedId}`, ownerToken, { content: '现在改喝美式' })
  expect(await ok<AiTurnMemory>('GET', url, ownerToken)).toMatchObject({
    items: [{ id: includedId, content: '现在改喝美式' }],
  })
  await ok('DELETE', `${memory}/items/${includedId}`, ownerToken)
  expect(await ok('GET', url, ownerToken)).toEqual({ status: 'used', items: [], hasUnavailableItems: true })

  await ok('PATCH', '/ai/settings', ownerToken, { streamEnabled: true, contextLimits: { memoryTokens: 0 } })
  const streamedReply = await generate(conversationId, 'without-memory')
  expect(await ok('GET', memoryUrl(conversationId, streamedReply.id), ownerToken)).toEqual({ status: 'unused' })

  await ok('POST', `/conversations/${conversationId}/messages/delete`, ownerToken, { messageIds: [reply.id] })
  expect((await request('GET', url, ownerToken)).status).toBe(404)
})
