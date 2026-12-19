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
let conversationId = ''
let selfActorId = ''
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
  selfActorId = created.json.actorId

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
      model: 'gpt-6-luna',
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
  conversationId = conv.json.conversation.id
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

describe('同行场景里不悄悄离开', () => {
  it.each(['active', 'daily', 'expired', 'distant'] as const)('%s: 到点上班，只通知在场的活跃场景', async (kind) => {
    const mode = await api('PATCH', `/ai/conversations/${conversationId}/mode`, {
      token, body: { chatMode: kind === 'daily' ? 'daily' : 'roleplay' },
    })
    expect(mode.status).toBe(200)
    expect((await api('PATCH', '/settings', {
      token, body: { worldNeedsEnabled: false, worldRoutinesEnabled: false },
    })).status).toBe(200)
    const sent = await api<{ message: { id: string } }>('POST', '/messages', {
      token, body: { conversationId, clientNonce: `routine-presence-${kind}`, type: 'text', content: '今天的风真舒服' },
    })
    expect(sent.status).toBeLessThan(300)
    if (kind === 'expired') {
      await sql("UPDATE messages SET created_at = $2 WHERE conversation_id = $1 AND sender_type = 'user'",
        [conversationId, Date.now() - 6 * 60_000])
    }

    await sql('DELETE FROM world_shifts WHERE actor_id = $1', [aiActorId])
    await sql("UPDATE world_actors SET location_id = $2, activity_kind = 'idle' WHERE id = $1", [aiActorId, storeLocationId])
    await sql("UPDATE world_actors SET location_id = $2 WHERE id = $1",
      [selfActorId, kind === 'distant' ? cafeLocationId : storeLocationId])
    await sql(
      `INSERT INTO world_shifts (id, world_id, actor_id, business_id, job_id, job_title, weekdays,
         start_minute, end_minute, hourly_wage, active, created_at)
         VALUES ($1, $2, $3, $4, NULL, '服务员', '0,1,2,3,4,5,6', 0, 1440, 100, 1, $5)`,
      [`depart-${kind}`, worldId, aiActorId, cafeBusinessId, Date.now()],
    )
    const response = await Promise.all([actorOf(aiActorId), actorOf(aiActorId)])
    expect(response.map((actor) => actor.locationId)).toEqual([cafeLocationId, cafeLocationId])
    const history = await api<{ messages: Array<{ senderType: string; content: string }> }>(
      'GET', `/conversations/${conversationId}/messages?limit=50`, { token },
    )
    expect(history.status).toBe(200)
    const notices = history.json.messages.filter((row) => row.senderType === 'system' && row.content.includes('到上班时间了'))
    // 只有第一种场景应通知；连读或其他场景均不能补出第二条。
    expect(notices.map((row) => row.content)).toEqual(['*阿禾到上班时间了，先去河岸咖啡。*'])
  })

  it('活跃同行时真的回住处，睡觉旁白只写一次', async () => {
    await sql('DELETE FROM world_shifts WHERE actor_id = $1', [aiActorId])
    await sql("UPDATE world_actors SET location_id = $2, activity_kind = 'idle' WHERE id = ANY($1::text[])",
      [[aiActorId, selfActorId], storeLocationId])
    await sql("UPDATE world_needs SET value = CASE WHEN need_key = 'energy' THEN 3 ELSE 95 END, settled_at = $2 WHERE actor_id = $1",
      [aiActorId, Date.now()])
    expect((await api('POST', '/messages', {
      token, body: { conversationId, clientNonce: 'routine-presence-sleep', type: 'text', content: '再陪我坐一会儿' },
    })).status).toBeLessThan(300)
    expect((await api('PATCH', '/settings', { token, body: { worldNeedsEnabled: true } })).status).toBe(200)
    const asleep = await Promise.all([actorOf(aiActorId), actorOf(aiActorId)])
    expect(asleep.map((actor) => actor.activityKind)).toEqual(['sleeping', 'sleeping'])
    expect(asleep[0]?.locationId).not.toBe(storeLocationId)
    const history = await api<{ messages: Array<{ senderType: string; content: string }> }>(
      'GET', `/conversations/${conversationId}/messages?limit=50`, { token },
    )
    expect(history.json.messages.filter((row) => row.senderType === 'system' && row.content === '*阿禾困了，先回家休息。*')).toHaveLength(1)
  })

  it('同行时去吃饭保留真实扣款与离场旁白', async () => {
    const stock = await sql<{ id: string; name: string }>("SELECT id, name FROM world_businesses WHERE world_id = $1 AND location_id = $2",
      [worldId, storeLocationId])
    const store = stock[0]!
    await sql("UPDATE world_businesses SET open_minute = 0, close_minute = 0 WHERE id = $1", [store.id])
    await sql("UPDATE world_products SET on_sale = 0 WHERE business_id <> $1 AND world_id = $2", [store.id, worldId])
    await sql("UPDATE world_actors SET location_id = $2, activity_kind = 'idle' WHERE id = ANY($1::text[])",
      [[aiActorId, selfActorId], cafeLocationId])
    await sql("UPDATE world_wallets SET balance = 50 WHERE actor_id = $1", [aiActorId])
    await sql("UPDATE world_needs SET value = CASE WHEN need_key = 'hunger' THEN 3 ELSE 95 END, settled_at = $2 WHERE actor_id = $1",
      [aiActorId, Date.now()])
    expect((await api('POST', '/messages', {
      token, body: { conversationId, clientNonce: 'routine-presence-meal', type: 'text', content: '聊到哪里了？' },
    })).status).toBeLessThan(300)
    expect((await actorOf(aiActorId)).locationId).toBe(storeLocationId)
    const wallet = await sql<{ balance: number }>("SELECT balance FROM world_wallets WHERE actor_id = $1", [aiActorId])
    expect(Number(wallet[0]?.balance)).toBeLessThan(50)
    const history = await api<{ messages: Array<{ senderType: string; content: string }> }>(
      'GET', `/conversations/${conversationId}/messages?limit=50`, { token },
    )
    expect(history.json.messages.filter((row) => row.senderType === 'system' &&
      row.content === `*阿禾饿了，先去${store.name}吃点东西。*`)).toHaveLength(1)
  })
})
