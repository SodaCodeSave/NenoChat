import { testDatabaseUrl } from './helpers/pg'
import { Client } from 'pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

/**
 * 店铺经济：顾客的钱进营收池，工资与房租从池里出。
 * 测试直接传 dayKey / minutes 给规则层，不依赖跑测试时的真实时刻。
 */

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-economy-'))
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
let storeBusinessId = ''
let storeLocationId = ''
let waterId = ''
let breadId = ''
let nowMinutes = 0
let weekday = 0

const WEEKDAY_INDEX: Record<string, number> = {
  周日: 0,
  周一: 1,
  周二: 2,
  周三: 3,
  周四: 4,
  周五: 5,
  周六: 6,
}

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

async function poolBalance(): Promise<number> {
  const rows = await sql<{ balance: number }>('SELECT balance FROM world_businesses WHERE id = $1', [
    storeBusinessId,
  ])
  return rows[0]?.balance ?? 0
}

async function setPoolBalance(balance: number): Promise<void> {
  await sql('UPDATE world_businesses SET balance = $2 WHERE id = $1', [storeBusinessId, balance])
}

async function ledgerOf(kind: string): Promise<Array<{ amount: number; memo: string }>> {
  return sql<{ amount: number; memo: string }>(
    'SELECT amount, memo FROM world_business_ledger WHERE business_id = $1 AND kind = $2 ORDER BY created_at',
    [storeBusinessId, kind],
  )
}

async function readMap(): Promise<any> {
  const res = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
  return res.json.map
}

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: { username: 'economy_user', password: 'pass12345', displayName: '小禾', device: device('dev-economy') },
  })
  token = reg.json.tokens.accessToken

  const created = await api<{ worldId: string; actorId: string }>('POST', '/world', {
    token,
    body: { name: '账本小镇' },
  })
  worldId = created.json.worldId

  const map = await readMap()
  const store = map.businesses.find((row: any) => row.key === 'town_store')
  storeBusinessId = store.id
  storeLocationId = store.locationId
  waterId = store.products.find((row: any) => row.key === 'store_water').id
  breadId = store.products.find((row: any) => row.key === 'store_bread').id

  weekday = WEEKDAY_INDEX[map.clock.weekdayName as string] ?? 0
  const [hh, mm] = (map.clock.hhmm as string).split(':').map(Number)
  nowMinutes = hh! * 60 + mm!

  const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
    token,
    body: {
      name: '账本商',
      baseUrl: 'https://example.com/v1',
      model: 'gpt-6-luna',
      apiKey: 'sk-economy-ai',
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

  // 第一次读地图就会把今天的房租与上货记掉，后面的断言从这里开始算
  await readMap()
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

describe('顾客的钱进营收池', () => {
  it('买一件水：池子按毛利率增加，进价单独记一笔', async () => {
    const before = await poolBalance()
    const bought = await api<{ result: any }>('POST', `/world/${worldId}/purchase`, {
      token,
      body: { productId: waterId, quantity: 1, clientNonce: 'economy-water-1' },
    })
    expect(bought.json.result.ok).toBe(true)
    expect(bought.json.result.total).toBe(6)

    // 售价 6、进价 2，池子只多 4
    expect(await poolBalance()).toBe(before + 4)

    const sale = await ledgerOf('sale')
    expect(sale.at(-1)!.amount).toBe(6)
    const cost = await ledgerOf('cost')
    expect(cost.at(-1)!.amount).toBe(-2)
  })

  it('钱不进店主个人钱包：店员的口袋只拿工资', async () => {
    const rows = await sql<{ balance: number }>(
      `SELECT w.balance FROM world_wallets w
         JOIN world_actors a ON a.id = w.actor_id
         JOIN world_businesses b ON b.owner_actor_id = a.id
        WHERE b.id = $1`,
      [storeBusinessId],
    )
    // 店员一开始就没钱，卖了东西也不会突然有钱
    expect(rows[0]?.balance ?? 0).toBe(0)
  })
})

describe('路人顾客', () => {
  it('卖出的单也进池，并扣掉进价', async () => {
    const { getDb } = await import('../src/db')
    const { runNpcCustomers } = await import('../src/services/world-service')
    const db = getDb()

    const before = await poolBalance()
    let saleRows: Array<{ kind: string; amount: number; memo: string }> = []

    // A sale elsewhere in town does not prove that this particular shop received one.
    for (let step = 0; step < 40 && saleRows.length === 0; step += 1) {
      const dayKey = new Date(Date.UTC(2026, 2, 1 + step)).toISOString().slice(0, 10)
      await runNpcCustomers(db, worldId, { dayKey, minutes: 12 * 60 })
      const prefix = `npc-sale:${storeBusinessId}:${dayKey}:`
      saleRows = await sql(
        'SELECT kind, amount, memo FROM world_business_ledger WHERE business_id = $1 AND starts_with(idempotency_key, $2)',
        [storeBusinessId, prefix],
      )
    }

    expect(saleRows).toHaveLength(2)
    const sale = saleRows.find((row) => row.kind === 'sale')!
    const cost = saleRows.find((row) => row.kind === 'cost')!
    expect(sale.memo).toContain('一位客人')
    expect(sale.amount).toBeGreaterThan(0)
    expect(cost.amount).toBeLessThan(0)
    expect(await poolBalance()).toBe(before + sale.amount + cost.amount)
  })
})

describe('房租', () => {
  it('一天只扣一次', async () => {
    const rows = await sql<{ n: string }>(
      `SELECT count(*)::text AS n FROM world_business_ledger WHERE business_id = $1 AND kind = 'rent'`,
      [storeBusinessId],
    )
    expect(rows[0]!.n).toBe('1')

    await readMap()
    await readMap()
    const again = await sql<{ n: string }>(
      `SELECT count(*)::text AS n FROM world_business_ledger WHERE business_id = $1 AND kind = 'rent'`,
      [storeBusinessId],
    )
    expect(again[0]!.n).toBe('1')
  })

  it('池子不够时只扣得出现有的，并记一笔欠租', async () => {
    const { getDb } = await import('../src/db')
    const { reconcileBusinesses } = await import('../src/services/world-service')
    const db = getDb()

    await setPoolBalance(10)
    // 抹掉今天的房租记录，模拟新的一天
    await sql(`DELETE FROM world_business_ledger WHERE business_id = $1 AND kind = 'rent'`, [storeBusinessId])

    await reconcileBusinesses(db, worldId, { dayKey: '2026-04-01', minutes: 0 })

    expect(await poolBalance()).toBe(0)
    const rent = await ledgerOf('rent')
    expect(rent).toHaveLength(1)
    expect(rent[0]!.amount).toBe(-10)
    expect(rent[0]!.memo).toContain('欠')

    const events = await sql<{ summary: string }>(
      `SELECT summary FROM world_events WHERE world_id = $1 AND kind = 'rent_due'`,
      [worldId],
    )
    expect(events.some((row) => row.summary.includes('欠'))).toBe(true)
  })
})

describe('欠薪', () => {
  it('池子空了，工资照结但拿不到钱，事件里写得清楚', async () => {
    await setPoolBalance(0)
    // 让这个人不按作息乱走，专心把班次跑完
    await sql('DELETE FROM world_routines WHERE actor_id = $1', [aiActorId])
    await sql('UPDATE world_actors SET location_id = $2 WHERE id = $1', [aiActorId, storeLocationId])
    await sql(
      `INSERT INTO world_shifts
         (id, world_id, actor_id, business_id, job_id, job_title, weekdays, start_minute, end_minute,
          hourly_wage, active, created_at)
       VALUES ($1, $2, $3, $4, NULL, '收银员', $5, $6, $7, 100, 1, $8)`,
      [`shift-economy`, worldId, aiActorId, storeBusinessId, String(weekday), nowMinutes - 10, nowMinutes + 20, Date.now()],
    )

    // 到点自动到岗，开一笔账
    await readMap()
    const open = await sql<{ id: string }>(
      `SELECT id FROM world_shift_sessions WHERE actor_id = $1 AND status = 'open'`,
      [aiActorId],
    )
    expect(open).toHaveLength(1)

    // 窗口整段过去：下一次对齐封账
    await sql(`UPDATE world_shifts SET start_minute = $1, end_minute = $2 WHERE id = $3`, [
      nowMinutes - 120,
      nowMinutes - 10,
      'shift-economy',
    ])
    await readMap()

    const wage = await sql<{ amount: number; memo: string }>(
      `SELECT amount, memo FROM world_transactions WHERE actor_id = $1 AND kind = 'wage'`,
      [aiActorId],
    )
    expect(wage).toHaveLength(1)
    expect(wage[0]!.amount).toBe(0)
    expect(wage[0]!.memo).toContain('欠')

    const unpaid = await sql<{ summary: string }>(
      `SELECT summary FROM world_events WHERE world_id = $1 AND kind = 'wage_unpaid'`,
      [worldId],
    )
    expect(unpaid).toHaveLength(1)
    expect(unpaid[0]!.summary).toMatch(/只付得出 0 .+还欠 \d+/)
  })
})

describe('补货', () => {
  it('当天卖完就不补，第二天的第一次对齐才摆满', async () => {
    const { getDb } = await import('../src/db')
    const { reconcileBusinesses } = await import('../src/services/world-service')
    const db = getDb()

    await sql('UPDATE world_products SET stock = 0 WHERE id = $1', [breadId])
    await readMap()
    const stillEmpty = await sql<{ stock: number }>('SELECT stock FROM world_products WHERE id = $1', [breadId])
    expect(stillEmpty[0]!.stock).toBe(0)

    // 抹掉今天的上货记录，模拟新的一天
    await sql(`DELETE FROM world_business_ledger WHERE business_id = $1 AND kind = 'restock'`, [storeBusinessId])
    await reconcileBusinesses(db, worldId, { dayKey: '2026-04-02', minutes: 0 })

    const refilled = await sql<{ stock: number }>('SELECT stock FROM world_products WHERE id = $1', [breadId])
    expect(refilled[0]!.stock).toBe(30)
  })

  it('补货不产生现金支出：进价已经随每笔销售扣过', async () => {
    const restock = await ledgerOf('restock')
    expect(restock.length).toBeGreaterThan(0)
    expect(restock.every((row) => row.amount === 0)).toBe(true)
  })
})
