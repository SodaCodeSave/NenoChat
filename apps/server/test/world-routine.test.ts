import { testDatabaseUrl } from './helpers/pg'
import { Client } from 'pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

/**
 * AI 的自主生活：有没有家、会不会自己走动、什么时候不许动。
 * 作息按时段生效，测试一律把作息改写成「整天都在某处」，不依赖跑测试的真实时间。
 */

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-routine-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''
let worldId = ''
let aiActorId = ''
let storeLocationId = ''
let cafeLocationId = ''
let cafeBusinessId = ''
let weekday = 0
let nowMinutes = 0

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

async function sql<T = any>(query: string, params: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  try {
    const result = await client.query(query, params)
    return result.rows as T[]
  } finally {
    await client.end()
  }
}

const WEEKDAY_INDEX: Record<string, number> = {
  周日: 0,
  周一: 1,
  周二: 2,
  周三: 3,
  周四: 4,
  周五: 5,
  周六: 6,
}

/** 把这个人所有作息压成一条「整天都在某处」，让推导结果与真实时间无关 */
async function pinRoutineTo(actorId: string, locationId: string): Promise<void> {
  await sql('DELETE FROM world_routines WHERE actor_id = $1', [actorId])
  await sql(
    `INSERT INTO world_routines
       (id, world_id, actor_id, location_id, weekdays, start_minute, end_minute,
        activity, activity_kind, priority, active, created_at)
     VALUES ($1, $2, $3, $4, $5, 0, 1440, '', 'idle', 5, 1, $6)`,
    [`routine-${actorId}`, worldId, actorId, locationId, '0,1,2,3,4,5,6', Date.now()],
  )
}

async function actorOf(actorId: string): Promise<{ locationId: string | null; activityKind: string }> {
  const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
  const actor = map.json.map.actors.find((row: any) => row.id === actorId)
  return { locationId: actor?.locationId ?? null, activityKind: actor?.activityKind ?? '' }
}

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: { username: 'routine_user', password: 'pass12345', displayName: '小禾', device: device('dev-routine') },
  })
  token = reg.json.tokens.accessToken

  const created = await api<{ worldId: string; actorId: string }>('POST', '/world', {
    token,
    body: { name: '作息小镇' },
  })
  worldId = created.json.worldId

  const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
  cafeLocationId = map.json.map.businesses.find((row: any) => row.key === 'riverside_cafe').locationId
  cafeBusinessId = map.json.map.businesses.find((row: any) => row.key === 'riverside_cafe').id
  storeLocationId = map.json.map.businesses.find((row: any) => row.key === 'town_store').locationId
  weekday = WEEKDAY_INDEX[map.json.map.clock.weekdayName as string] ?? 0
  const [hh, mm] = (map.json.map.clock.hhmm as string).split(':').map(Number)
  nowMinutes = hh! * 60 + mm!

  const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
    token,
    body: {
      name: '作息商',
      baseUrl: 'https://example.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-routine-ai',
      keyLocation: 'local',
    },
  })
  const persona = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
    token,
    body: { name: '阿禾', systemPrompt: '你是阿禾，喜欢在镇上乱走。', replyStyle: 'chatty' },
  })
  const conv = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
    token,
    body: { personaId: persona.json.persona.id, providerId: provider.json.provider.id },
  })
  const bound = await api<{ worldId: string; actorId: string }>('POST', `/ai/sessions/${conv.json.conversation.id}/world`, {
    token,
    body: { worldId },
  })
  aiActorId = bound.json.actorId
})

afterAll(async () => {
  await app.close()
  const { closeDb } = await import('../src/db')
  await closeDb()
  try {
    rmSync(dataDir, { recursive: true, force: true })
  } catch {
    /* 忽略 */
  }
})

describe('AI 的自主生活', () => {
  it('接入世界就有家、有作息，并且立刻出现在地图上', async () => {
    const actor = await sql<{ home_location_id: string | null; location_id: string | null }>(
      'SELECT home_location_id, location_id FROM world_actors WHERE id = $1',
      [aiActorId],
    )
    expect(actor[0]!.home_location_id).toBeTruthy()
    expect(actor[0]!.location_id).toBe(actor[0]!.home_location_id)

    const routines = await sql<{ id: string }>('SELECT id FROM world_routines WHERE actor_id = $1', [aiActorId])
    // 默认作息覆盖一天的每个时刻，至少得有几段才走得出「家」
    expect(routines.length).toBeGreaterThanOrEqual(5)
  })

  it('没有班的时候按作息自己走过去', async () => {
    await sql('DELETE FROM world_shifts WHERE actor_id = $1', [aiActorId])
    await pinRoutineTo(aiActorId, storeLocationId)

    const actor = await actorOf(aiActorId)
    expect(actor.locationId).toBe(storeLocationId)
  })

  it('已经在该在的地方不重复写事件', async () => {
    const before = await sql<{ n: string }>(
      `SELECT count(*)::text AS n FROM world_events WHERE kind = 'roam' AND actor_id = $1`,
      [aiActorId],
    )
    await actorOf(aiActorId)
    const after = await sql<{ n: string }>(
      `SELECT count(*)::text AS n FROM world_events WHERE kind = 'roam' AND actor_id = $1`,
      [aiActorId],
    )
    expect(after[0]!.n).toBe(before[0]!.n)
  })

  it('在岗的人不会被作息从岗位上拉走', async () => {
    await sql(
      `INSERT INTO world_shifts
         (id, world_id, actor_id, business_id, job_id, job_title, weekdays, start_minute, end_minute,
          hourly_wage, active, created_at)
       VALUES ($1, $2, $3, $4, NULL, '服务员', $5, $6, $7, 100, 1, $8)`,
      [`shift-${aiActorId}`, worldId, aiActorId, cafeBusinessId, String(weekday), nowMinutes - 5, nowMinutes + 60, Date.now()],
    )
    await pinRoutineTo(aiActorId, storeLocationId)

    const actor = await actorOf(aiActorId)
    expect(actor.locationId).toBe(cafeLocationId)
    expect(actor.activityKind).toBe('working')
  })

  it('和用户待在一起时不被作息带走', async () => {
    await sql('DELETE FROM world_shifts WHERE actor_id = $1', [aiActorId])

    // 先把用户和 AI 都放到便利店，再把作息改成「去咖啡店」
    await api('POST', `/world/${worldId}/move`, { token, body: { locationId: storeLocationId } })
    await pinRoutineTo(aiActorId, storeLocationId)
    expect((await actorOf(aiActorId)).locationId).toBe(storeLocationId)

    await pinRoutineTo(aiActorId, cafeLocationId)
    const actor = await actorOf(aiActorId)
    expect(actor.locationId).toBe(storeLocationId)
  })
})
