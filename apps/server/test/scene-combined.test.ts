import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { testDatabaseUrl } from './helpers/pg'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-scene-combined-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'scene-combined-test-jwt'
process.env.SECRET_KEY = 'scene-combined-test-aes'

const received: string[] = []
const upstream = createServer((req, res) => {
  let raw = ''
  req.on('data', (chunk) => { raw += chunk })
  req.on('end', () => {
    const parsed = JSON.parse(raw)
    received.push(JSON.stringify(parsed.messages))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content: '*我递过一杯热茶。* 喝点茶吧。' } }] }))
  })
})

let app: FastifyInstance
let token = ''
async function call(method: 'GET' | 'POST' | 'PATCH', endpoint: string, payload?: unknown) {
  const res = await app.inject({
    method,
    url: '/api/v1' + endpoint,
    headers: {
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(payload !== undefined ? { payload: JSON.stringify(payload) } : {}),
  })
  expect(res.statusCode, res.body).toBe(200)
  return res.json()
}

beforeAll(async () => {
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()
  const account = await call('POST', '/auth/register', {
    username: 'scene_combined',
    displayName: '场景联测',
    password: 'fixture-password-123',
    device: { id: 'scene-combined', name: 'Fixture', platform: 'win32', appVersion: '0.1.0' },
  })
  token = account.tokens.accessToken
})

afterAll(async () => {
  if (app) await app.close()
  const { closeDb } = await import('../src/db')
  await closeDb()
  upstream.closeAllConnections()
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
  rmSync(dataDir, { recursive: true, force: true })
})

it('当前场景与场外说明可同时生效；下一轮保留场景、说明不进入后续剧情或历史', async () => {
  const baseUrl = 'http://127.0.0.1:' + (upstream.address() as AddressInfo).port + '/v1'
  const { provider } = await call('POST', '/ai/providers', {
    name: '场景联测上游', baseUrl, model: 'fixture-model', apiKey: 'fixture-key', keyLocation: 'server',
  })
  const { persona } = await call('POST', '/ai/personas', {
    name: '热茶角色', systemPrompt: '你是朋友。', providerId: provider.id, defaultChatMode: 'roleplay',
  })
  const { conversation } = await call('POST', '/ai/conversations', { personaId: persona.id, providerId: provider.id })
  const conversationId = conversation.id as string
  const scene = '兰花旅店雨夜的屋顶花房'
  const note = '单轮场外说明：请把这一幕的叙事节奏放慢'
  const setting = await call('PATCH', '/ai/conversations/' + conversationId + '/current-scene', { currentScene: scene })
  expect(setting.currentScene).toBe(scene)

  const first = 'THERMOS-STORY-TEST-ONE'
  const firstNonce = 'scene-combined-turn-one'
  const { message } = await call('POST', '/messages', {
    conversationId, clientNonce: firstNonce, type: 'text', content: first,
  })
  await call('POST', '/ai/generations/scene-note', {
    conversationId, clientNonce: firstNonce, content: first, providerId: provider.id,
    retryUserMessageId: message.id, sceneNote: note,
  })
  const firstPrompt = received.findLast((item) => item.includes(first))
  expect(firstPrompt).toContain(scene)
  expect(firstPrompt).toContain(note)

  const second = 'THERMOS-STORY-TEST-TWO'
  await call('POST', '/ai/generations', {
    conversationId, clientNonce: 'scene-combined-turn-two', content: second, providerId: provider.id,
  })
  const secondPrompt = received.findLast((item) => item.includes(second))
  expect(secondPrompt).toContain(scene)
  expect(secondPrompt).toContain(first)
  expect(secondPrompt).not.toContain(note)
  const { messages } = await call('GET', '/conversations/' + conversationId + '/messages?limit=50')
  expect(messages.filter((row: { content: string }) => row.content === first)).toHaveLength(1)
  expect(JSON.stringify(messages)).not.toContain(note)
})
