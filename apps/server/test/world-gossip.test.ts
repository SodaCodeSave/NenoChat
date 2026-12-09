import { testDatabaseUrl } from './helpers/pg'
import { Client } from 'pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

/**
 * 情报传播：一句话说出口之后，它会以什么形式留在镇上、又怎么传到下一个人耳朵里。
 * 断言只看事件、见证通道与上下文文本，不依赖模型。
 */

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-gossip-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''
let ownerId = ''
let worldId = ''
let userActorId = ''
let actorA = ''
let actorB = ''
let actorC = ''
let cafeLocationId = ''
let cafeBusinessId = ''
let storeLocationId = ''
let homeLocationId = ''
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

async function setPatch(patch: Record<string, boolean>): Promise<void> {
  const res = await api('PATCH', '/settings', { token, body: patch })
  expect(res.status).toBe(200)
}

async function place(actorIds: string[], locationId: string): Promise<void> {
  await sql(
    `UPDATE world_actors SET location_id = $1, activity = '在聊天', activity_kind = 'idle'
      WHERE id = ANY($2::text[])`,
    [locationId, actorIds],
  )
}

/** 把某个人的作息压成一条「整天都在某处」，让推导结果与真实时间无关 */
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

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: { username: 'gossip_user', password: 'pass12345', displayName: '小禾', device: device('dev-gossip') },
  })
  token = reg.json.tokens.accessToken

  const created = await api<{ worldId: string }>('POST', '/world', { token, body: { name: '传话小镇' } })
  worldId = created.json.worldId

  const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
  const cafe = map.json.map.businesses.find((row: any) => row.key === 'riverside_cafe')
  cafeLocationId = cafe.locationId
  cafeBusinessId = cafe.id
  storeLocationId = map.json.map.businesses.find((row: any) => row.key === 'town_store').locationId
  homeLocationId = map.json.map.locations.find((row: any) => row.kind === 'home').id
  userActorId = map.json.map.actors.find((row: any) => row.isSelf).id
  weekday = WEEKDAY_INDEX[map.json.map.clock.weekdayName as string] ?? 0
  const [hh, mm] = (map.json.map.clock.hhmm as string).split(':').map(Number)
  nowMinutes = hh! * 60 + mm!

  const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
    token,
    body: {
      name: '传话商',
      baseUrl: 'https://example.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-gossip-ai',
      keyLocation: 'local',
    },
  })

  const ids: string[] = []
  for (const name of ['阿禾', '阿杯', '阿盏']) {
    const persona = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
      token,
      body: { name, systemPrompt: `你是${name}，镇上的人。`, replyStyle: 'chatty' },
    })
    const conv = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
      token,
      body: { personaId: persona.json.persona.id, providerId: provider.json.provider.id },
    })
    const bound = await api<{ actorId: string }>('POST', `/ai/sessions/${conv.json.conversation.id}/world`, {
      token,
      body: { worldId },
    })
    ids.push(bound.json.actorId)
  }
  actorA = ids[0]!
  actorB = ids[1]!
  actorC = ids[2]!

  const owner = await sql<{ owner_id: string }>('SELECT owner_id FROM world_actors WHERE id = $1', [userActorId])
  ownerId = owner[0]!.owner_id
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

describe('一句话在镇上的旅程', () => {
  it('对话落成事件：当事人按亲历记账，同地点的旁人按「听见」记账', async () => {
    const { getDb } = await import('../src/db')
    const worldService = await import('../src/services/world-service')
    const db = getDb()

    await place([userActorId, actorA, actorB], cafeLocationId)
    await worldService.recordWorldTalk(db, {
      ownerId,
      worldId,
      anchorActorId: userActorId,
      speakers: [
        { id: userActorId, name: '小禾' },
        { id: actorA, name: '阿禾' },
      ],
      topic: '明天集市要不要一起去',
    })

    const events = await sql<{ id: string; summary: string; location_id: string }>(
      `SELECT id, summary, location_id FROM world_events WHERE kind = 'talk'`,
    )
    expect(events).toHaveLength(1)
    expect(events[0]!.location_id).toBe(cafeLocationId)
    // 摘要只交代「谁在哪聊到什么」，不把原话整段搬出去
    expect(events[0]!.summary).toContain('明天集市要不要一起去')
    expect(events[0]!.summary).toContain('河岸咖啡')

    const witnesses = await sql<{ actor_id: string; channel: string }>(
      'SELECT actor_id, channel FROM world_event_witnesses WHERE event_id = $1 ORDER BY channel',
      [events[0]!.id],
    )
    const byActor = new Map(witnesses.map((row) => [row.actor_id, row.channel]))
    expect(byActor.get(userActorId)).toBe('present')
    expect(byActor.get(actorA)).toBe('present')
    expect(byActor.get(actorB)).toBe('heard')
  })

  it('后来的人站在同一个地点，会在上下文里「听说」这件事', async () => {
    const { getDb } = await import('../src/db')
    const worldService = await import('../src/services/world-service')
    const db = getDb()

    // 阿盏一直在公寓，没听见也没有见证记录；现在走进咖啡馆
    await place([actorC], cafeLocationId)
    const bundle = await worldService.buildWorldContext(db, {
      ownerId,
      worldId,
      actorId: actorC,
      budgetTokens: 900,
    })
    expect(bundle.text).toContain('你听说的')
    expect(bundle.text).toContain('明天集市要不要一起去')
  })

  it('同一屋檐下才会转述：知情的人把话补进新来者的见证里', async () => {
    const { getDb } = await import('../src/db')
    const worldService = await import('../src/services/world-service')
    const db = getDb()

    // 阿杯当时就在场，是知情者；阿盏刚进来，两人此刻同店
    await place([actorB, actorC], cafeLocationId)
    await worldService.reconcileWorld(db, worldId)

    const told = await sql<{ actor_id: string; channel: string; via_actor_id: string | null }>(
      `SELECT w.actor_id, w.channel, w.via_actor_id
         FROM world_event_witnesses w
         JOIN world_events e ON e.id = w.event_id
        WHERE e.kind = 'talk' AND w.actor_id = $1`,
      [actorC],
    )
    expect(told).toHaveLength(1)
    expect(told[0]!.channel).toBe('told')
    // 转述者必须当时真的在场且知道这件事，不能是刚进来的阿盏自己
    expect(told[0]!.via_actor_id).toBeTruthy()
    expect(told[0]!.via_actor_id).not.toBe(actorC)

    // 已经在见证里的事件不再重复当作「听说」
    const bundle = await worldService.buildWorldContext(db, {
      ownerId,
      worldId,
      actorId: actorC,
      budgetTokens: 900,
    })
    expect(bundle.text).not.toContain('你听说的')
    expect(bundle.text).toContain('明天集市要不要一起去')
  })

  it('关掉传话开关后：对话不留痕，上下文也不再出现听说', async () => {
    const { getDb } = await import('../src/db')
    const worldService = await import('../src/services/world-service')
    const db = getDb()

    await setPatch({ worldGossip: false })
    const before = await sql<{ n: string }>(`SELECT count(*)::text AS n FROM world_events WHERE kind = 'talk'`)

    await place([userActorId, actorA], cafeLocationId)
    await worldService.recordWorldTalk(db, {
      ownerId,
      worldId,
      anchorActorId: userActorId,
      speakers: [{ id: userActorId, name: '小禾' }],
      topic: '关掉之后这句话不该被记住',
    })

    const after = await sql<{ n: string }>(`SELECT count(*)::text AS n FROM world_events WHERE kind = 'talk'`)
    expect(after[0]!.n).toBe(before[0]!.n)

    await place([actorC], cafeLocationId)
    const bundle = await worldService.buildWorldContext(db, {
      ownerId,
      worldId,
      actorId: actorC,
      budgetTokens: 900,
    })
    expect(bundle.text).not.toContain('你听说的')

    await setPatch({ worldGossip: true })
  })

  it('关掉自主作息后，AI 不再按作息自己走动', async () => {
    const { getDb } = await import('../src/db')
    const worldService = await import('../src/services/world-service')
    const db = getDb()

    await sql('DELETE FROM world_shifts WHERE actor_id = $1', [actorC])
    await place([actorC], homeLocationId)
    await pinRoutineTo(actorC, storeLocationId)

    await setPatch({ worldRoutinesEnabled: false })
    await worldService.reconcileWorld(db, worldId)
    let row = await sql<{ location_id: string }>('SELECT location_id FROM world_actors WHERE id = $1', [actorC])
    expect(row[0]!.location_id).toBe(homeLocationId)

    await setPatch({ worldRoutinesEnabled: true })
    await worldService.reconcileWorld(db, worldId)
    row = await sql<{ location_id: string }>('SELECT location_id FROM world_actors WHERE id = $1', [actorC])
    expect(row[0]!.location_id).toBe(storeLocationId)
  })

  it('关掉整班结算后，离开工作地点当场封账', async () => {
    const { getDb } = await import('../src/db')
    const worldService = await import('../src/services/world-service')
    const db = getDb()

    await sql('DELETE FROM world_shifts WHERE actor_id = $1', [actorA])
    await sql(
      `INSERT INTO world_shifts
         (id, world_id, actor_id, business_id, job_id, job_title, weekdays, start_minute, end_minute,
          hourly_wage, active, created_at)
       VALUES ($1, $2, $3, $4, NULL, '咖啡师', $5, $6, $7, 120, 1, $8)`,
      [
        `shift-${actorA}`,
        worldId,
        actorA,
        cafeBusinessId,
        String(weekday),
        nowMinutes - 5,
        nowMinutes + 120,
        Date.now(),
      ],
    )
    await place([actorA], cafeLocationId)
    await worldService.reconcileWorld(db, worldId)

    const open = await sql<{ id: string }>(
      `SELECT id FROM world_shift_sessions WHERE actor_id = $1 AND status = 'open'`,
      [actorA],
    )
    expect(open).toHaveLength(1)
    // 假装已经干了半小时
    await sql('UPDATE world_shift_sessions SET started_at = started_at - $1 WHERE id = $2', [
      30 * 60_000,
      open[0]!.id,
    ])

    await setPatch({ worldFullShiftWage: false })
    await place([actorA], storeLocationId)
    await worldService.reconcileWorld(db, worldId)

    const settled = await sql<{ status: string; minutes: number; wage: number }>(
      'SELECT status, minutes, wage FROM world_shift_sessions WHERE id = $1',
      [open[0]!.id],
    )
    expect(settled[0]!.status).toBe('closed')
    expect(settled[0]!.minutes).toBe(30)
    expect(settled[0]!.wage).toBe(60)

    await setPatch({ worldFullShiftWage: true })
  })
})
