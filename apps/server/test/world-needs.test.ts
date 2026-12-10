import { testDatabaseUrl } from './helpers/pg'
import { Client } from 'pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

/**
 * AI 的三餐：饿了会自己买、没钱会停在原地挨饿、困了回家睡、用户给钱就能吃上。
 * 需求一律直接改库里的值来驱动，不依赖跑测试时的真实时刻。
 */

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-needs-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''
let worldId = ''
let ownerId = ''
let aiActorId = ''
/** 专门用来测「没钱 → 挨饿 → 有人给钱 → 吃上」的第二个角色，避免被别处的幂等槽串味 */
let brotherActorId = ''
let userActorId = ''
let storeLocationId = ''
let cafeLocationId = ''
let homeLocationId = ''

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

/** 把作息压成「整天都在某处」，让人不会在断言前被作息挪走 */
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

async function setNeed(actorId: string, needKey: string, value: number): Promise<void> {
  await sql(
    `UPDATE world_needs SET value = $3, settled_at = $4 WHERE actor_id = $1 AND need_key = $2`,
    [actorId, needKey.toLowerCase(), value, Date.now()],
  )
}

async function setBalance(actorId: string, balance: number): Promise<void> {
  await sql('UPDATE world_wallets SET balance = $2 WHERE actor_id = $1', [actorId, balance])
}

async function balanceOf(actorId: string): Promise<number> {
  const rows = await sql<{ balance: number }>('SELECT balance FROM world_wallets WHERE actor_id = $1', [actorId])
  return rows[0]?.balance ?? 0
}

async function needValue(actorId: string, needKey: string): Promise<number> {
  const rows = await sql<{ value: number }>(
    'SELECT value FROM world_needs WHERE actor_id = $1 AND need_key = $2',
    [actorId, needKey],
  )
  return rows[0]?.value ?? -1
}

async function actorOf(actorId: string): Promise<{ locationId: string | null; activityKind: string; activity: string }> {
  const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
  const actor = map.json.map.actors.find((row: any) => row.id === actorId)
  return {
    locationId: actor?.locationId ?? null,
    activityKind: actor?.activityKind ?? '',
    activity: actor?.activity ?? '',
  }
}

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: { username: 'needs_user', password: 'pass12345', displayName: '小禾', device: device('dev-needs') },
  })
  token = reg.json.tokens.accessToken

  const created = await api<{ worldId: string; actorId: string }>('POST', '/world', {
    token,
    body: { name: '三餐小镇' },
  })
  worldId = created.json.worldId
  userActorId = created.json.actorId
  const ownerRow = await sql<{ owner_id: string }>('SELECT owner_id FROM worlds WHERE id = $1', [worldId])
  ownerId = ownerRow[0]!.owner_id

  const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
  storeLocationId = map.json.map.businesses.find((row: any) => row.key === 'town_store').locationId
  cafeLocationId = map.json.map.businesses.find((row: any) => row.key === 'riverside_cafe').locationId
  homeLocationId = map.json.map.locations.find((row: any) => row.kind === 'home').id

  const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
    token,
    body: {
      name: '三餐商',
      baseUrl: 'https://example.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-needs-ai',
      keyLocation: 'local',
    },
  })
  const persona = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
    token,
    body: { name: '阿禾', systemPrompt: '你是阿禾。', replyStyle: 'chatty' },
  })
  const conv = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
    token,
    body: { personaId: persona.json.persona.id, providerId: provider.json.provider.id },
  })
  const bound = await api<{ actorId: string }>('POST', `/ai/sessions/${conv.json.conversation.id}/world`, {
    token,
    body: { worldId },
  })
  aiActorId = bound.json.actorId

  const persona2 = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
    token,
    body: { name: '阿竹', systemPrompt: '你是阿竹。', replyStyle: 'chatty' },
  })
  const conv2 = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
    token,
    body: { personaId: persona2.json.persona.id, providerId: provider.json.provider.id },
  })
  const bound2 = await api<{ actorId: string }>('POST', `/ai/sessions/${conv2.json.conversation.id}/world`, {
    token,
    body: { worldId },
  })
  brotherActorId = bound2.json.actorId
  await pinRoutineTo(brotherActorId, storeLocationId)

  // 便利店全天营业，白天夜里都能买到东西；作息先钉死，人不会被挪来挪去
  await pinRoutineTo(aiActorId, storeLocationId)
  await sql(
    `UPDATE world_products SET stock = 30
      WHERE business_id = (SELECT business_id FROM world_products WHERE prod_key = 'store_bread' LIMIT 1)`,
  )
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

describe('需求结算', () => {
  it('接入世界就有身体状态，且不会一落地就饿', async () => {
    const rows = await sql<{ need_key: string; value: number }>(
      'SELECT need_key, value FROM world_needs WHERE actor_id = $1 ORDER BY need_key',
      [aiActorId],
    )
    expect(rows.map((row) => row.need_key)).toEqual(['energy', 'hunger'])
    expect(rows.every((row) => row.value > 60)).toBe(true)
  })

  it('长时间没人管会自己饿下去', async () => {
    // 结算点推到一个小时前，读一次地图就该掉掉一小时的饱腹
    await sql(`UPDATE world_needs SET value = 80, settled_at = $2 WHERE actor_id = $1`, [
      aiActorId,
      Date.now() - 60 * 60_000,
    ])
    await actorOf(aiActorId)
    expect(await needValue(aiActorId, 'hunger')).toBeLessThan(80)
  })
})

describe('饿了会自己买饭', () => {
  it('有钱就去买，钱包减少、饱腹回升、位置落到店里', async () => {
    await setBalance(aiActorId, 50)
    await setNeed(aiActorId, 'hunger', 5)
    await setNeed(aiActorId, 'energy', 90)

    const actor = await actorOf(aiActorId)
    expect(actor.locationId).toBe(storeLocationId)
    expect(actor.activityKind).toBe('eating')
    expect(actor.activity).toContain('吃')

    // 便利店最便宜的食物是面包 12
    expect(await balanceOf(aiActorId)).toBe(38)
    expect(await needValue(aiActorId, 'hunger')).toBeGreaterThan(55)

    const bought = await sql<{ kind: string; amount: number }>(
      `SELECT kind, amount FROM world_transactions WHERE actor_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [aiActorId],
    )
    expect(bought[0]!.kind).toBe('purchase')
    expect(bought[0]!.amount).toBe(-12)
  })

  it('同一分钟里再对齐一次不会连吃两顿', async () => {
    await setNeed(aiActorId, 'hunger', 5)
    const before = await balanceOf(aiActorId)
    await actorOf(aiActorId)
    expect(await balanceOf(aiActorId)).toBe(before)
  })
})

describe('没钱时', () => {
  it('停在原地、标明挨饿，并且只记一次', async () => {
    await setBalance(brotherActorId, 0)
    await setNeed(brotherActorId, 'hunger', 5)
    await setNeed(brotherActorId, 'energy', 90)

    const actor = await actorOf(brotherActorId)
    expect(actor.activityKind).toBe('hungry')
    expect(actor.activity).toContain('没钱')

    const first = await sql<{ n: string }>(
      `SELECT count(*)::text AS n FROM world_events WHERE kind = 'need' AND actor_id = $1`,
      [brotherActorId],
    )
    expect(Number(first[0]!.n)).toBe(1)

    await actorOf(brotherActorId)
    const second = await sql<{ n: string }>(
      `SELECT count(*)::text AS n FROM world_events WHERE kind = 'need' AND actor_id = $1`,
      [brotherActorId],
    )
    expect(second[0]!.n).toBe(first[0]!.n)
  })

  it('用户给的钱能真的让他吃上饭', async () => {
    const { getDb } = await import('../src/db')
    const { transferToActor } = await import('../src/services/world-service')

    await api('POST', `/world/${worldId}/move`, { token, body: { locationId: storeLocationId } })
    const given = await transferToActor(getDb(), {
      worldId,
      ownerId,
      fromActorId: userActorId,
      toActorId: brotherActorId,
      amount: 20,
      memo: '饭钱',
      idempotencyKey: 'test-give-meal',
    })
    expect(given.ok).toBe(true)

    const actor = await actorOf(brotherActorId)
    expect(actor.activityKind).toBe('eating')
    // 给了 20，面包 12，剩下 8
    expect(await balanceOf(brotherActorId)).toBe(8)
  })
})

describe('困了回家睡', () => {
  it('精力见底就回住处，睡醒后不再是 sleeping', async () => {
    await setNeed(aiActorId, 'hunger', 95)
    await setNeed(aiActorId, 'energy', 3)

    const asleep = await actorOf(aiActorId)
    expect(asleep.locationId).toBe(homeLocationId)
    expect(asleep.activityKind).toBe('sleeping')

    // 睡够之后必须自己醒，否则作息会以为他一直睡着，人再也不动
    await setNeed(aiActorId, 'energy', 99)
    const woke = await actorOf(aiActorId)
    expect(woke.activityKind).not.toBe('sleeping')
  })
})

describe('转账', () => {
  it('只能给身边的人', async () => {
    const { getDb } = await import('../src/db')
    const { transferToActor } = await import('../src/services/world-service')

    await api('POST', `/world/${worldId}/move`, { token, body: { locationId: cafeLocationId } })
    const far = await transferToActor(getDb(), {
      worldId,
      ownerId,
      fromActorId: userActorId,
      toActorId: aiActorId,
      amount: 10,
      idempotencyKey: 'test-give-far',
    })
    expect(far.ok).toBe(false)
    expect(far.reason).toBe('not_nearby')
  })

  it('重复提交同一个幂等键不会二次扣钱', async () => {
    const { getDb } = await import('../src/db')
    const { transferToActor } = await import('../src/services/world-service')

    await api('POST', `/world/${worldId}/move`, { token, body: { locationId: storeLocationId } })
    const moveAi = await sql('UPDATE world_actors SET location_id = $2 WHERE id = $1', [
      aiActorId,
      storeLocationId,
    ])
    void moveAi

    const before = await balanceOf(userActorId)
    const args = {
      worldId,
      ownerId,
      fromActorId: userActorId,
      toActorId: aiActorId,
      amount: 7,
      idempotencyKey: 'test-give-once',
    }
    const once = await transferToActor(getDb(), args)
    const twice = await transferToActor(getDb(), args)
    expect(once.ok).toBe(true)
    expect(twice.replayed).toBe(true)
    expect(await balanceOf(userActorId)).toBe(before - 7)

    const rows = await sql<{ n: string }>(
      `SELECT count(*)::text AS n FROM world_transactions WHERE idempotency_key LIKE 'test-give-once%'`,
    )
    expect(rows[0]!.n).toBe('2')
  })
})
