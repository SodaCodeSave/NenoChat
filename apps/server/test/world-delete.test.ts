import { testDatabaseUrl } from './helpers/pg'
import { Client } from 'pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-world-delete-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let client: Client
let token = ''
let otherToken = ''
let worldId = ''
let conversationId = ''

function device(id: string) {
  return { id, name: `设备-${id}`, platform: 'win32', appVersion: '0.1.0' }
}

async function api<T = any>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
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

async function countOf(table: string, value: string): Promise<number> {
  const { rows } = await client.query(`SELECT COUNT(*)::int AS n FROM ${table} WHERE world_id = $1`, [value])
  return rows[0].n
}

beforeAll(async () => {
  client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: { username: 'world_deleter', password: 'pass12345', displayName: '小禾', device: device('dev-del-1') },
  })
  token = reg.json.tokens.accessToken

  const other = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: { username: 'world_other', password: 'pass12345', displayName: '别人', device: device('dev-del-2') },
  })
  otherToken = other.json.tokens.accessToken

  const created = await api<{ worldId: string }>('POST', '/world', { token, body: { name: '待删小镇' } })
  worldId = created.json.worldId

  const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
    token,
    body: {
      name: '删除测试服务商',
      baseUrl: 'http://127.0.0.1:9/v1',
      model: 'stub-model',
      apiKey: 'sk-stub',
      keyLocation: 'server',
    },
  })
  const persona = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
    token,
    body: { name: '小禾', systemPrompt: '你是小禾。', replyStyle: 'chatty', defaultChatMode: 'roleplay' },
  })
  const conv = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
    token,
    body: { personaId: persona.json.persona.id, providerId: provider.json.provider.id },
  })
  conversationId = conv.json.conversation.id
  await api('POST', `/ai/sessions/${conversationId}/world`, { token, body: { worldId } })
})

afterAll(async () => {
  await app?.close()
  await client?.end()
  rmSync(dataDir, { recursive: true, force: true })
})

describe('删除世界', () => {
  it('别人的世界删不掉，世界还在', async () => {
    const result = await api('DELETE', `/world/${worldId}`, { token: otherToken })
    expect(result.status).toBe(404)
    const list = await api<{ worlds: Array<{ id: string }> }>('GET', '/world', { token })
    expect(list.json.worlds.some((row) => row.id === worldId)).toBe(true)
  })

  it('删除时解绑所有接入的会话，并级联清掉城市数据', async () => {
    expect(await countOf('world_locations', worldId)).toBeGreaterThan(0)
    expect(await countOf('world_actors', worldId)).toBeGreaterThan(0)

    const result = await api<{ ok: boolean; unboundSessions: number }>('DELETE', `/world/${worldId}`, { token })
    expect(result.status).toBe(200)
    expect(result.json).toEqual({ ok: true, unboundSessions: 1 })

    const session = await client.query('SELECT world_id, actor_id FROM ai_sessions WHERE conversation_id = $1', [
      conversationId,
    ])
    expect(session.rows[0].world_id).toBeNull()
    expect(session.rows[0].actor_id).toBeNull()

    const bound = await api<{ world: unknown; actorId: unknown }>('GET', `/ai/sessions/${conversationId}/world`, {
      token,
    })
    expect(bound.json.world).toBeNull()
    expect(bound.json.actorId).toBeNull()

    for (const table of [
      'world_locations',
      'world_businesses',
      'world_products',
      'world_actors',
      'world_wallets',
      'world_transactions',
      'world_events',
      'world_jobs',
      'world_shifts',
      'world_shift_sessions',
    ]) {
      expect(await countOf(table, worldId), table).toBe(0)
    }
  })

  it('删掉后列表不再有，重复删返回 404', async () => {
    const list = await api<{ worlds: Array<{ id: string }> }>('GET', '/world', { token })
    expect(list.json.worlds.some((row) => row.id === worldId)).toBe(false)

    const again = await api('DELETE', `/world/${worldId}`, { token })
    expect(again.status).toBe(404)
  })
})
