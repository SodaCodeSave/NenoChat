import { testDatabaseUrl } from './helpers/pg'
import { Client } from 'pg'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { WorldClockSnapshot } from '@nenochat/shared'

const dataDir = mkdtempSync(path.join(os.tmpdir(), 'nenochat-clock-api-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''
let outsiderToken = ''
let worldId = ''
let actorId = ''
const clockPath = () => `/world/${worldId}/clock`

async function api<T = any>(
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  body?: unknown,
  authToken = token,
): Promise<{ status: number; body: T }> {
  const result = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: authToken ? { authorization: `Bearer ${authToken}` } : {},
    ...(body === undefined ? {} : { payload: body as object }),
  })
  return { status: result.statusCode, body: result.json() as T }
}

async function sql<T = any>(query: string, params: unknown[] = []): Promise<T[]> {
  const db = new Client({ connectionString: process.env.DATABASE_URL })
  await db.connect()
  try {
    return (await db.query(query, params)).rows as T[]
  } finally {
    await db.end()
  }
}

async function newWorld() {
  const result = await api('POST', '/world', { name: '虚拟时间测试镇' })
  expect(result.status).toBe(200)
  worldId = result.body.worldId
  actorId = result.body.actorId
}

async function clock() {
  const response = await api<{ clock: WorldClockSnapshot }>('GET', clockPath())
  expect(response.status).toBe(200)
  return response.body.clock
}

async function jump(hhmm: string) {
  const response = await api<{ clock: WorldClockSnapshot }>('POST', clockPath() + '/jump', { hhmm })
  expect(response.status).toBe(200)
  return response.body.clock
}

async function freezeAt(local: string) {
  const response = await api('PATCH', clockPath(), { mode: 'virtual', rate: 0 })
  expect(response.status).toBe(200)
  // Seed only this test world's starting calendar, so tests never depend on the machine clock.
  await sql('UPDATE worlds SET tz = $1, clock_anchor_virtual = $2 WHERE id = $3', [
    'Asia/Shanghai', Date.parse(`${local}:00+08:00`), worldId,
  ])
}

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()
  async function register(username: string) {
    const response = await api('POST', '/auth/register', {
      username, password: 'pass12345', displayName: username,
      device: { id: `device-${username}`, name: 'clock-test', platform: 'win32', appVersion: '1.0.0' },
    })
    expect(response.status).toBeLessThan(300)
    return response.body.tokens.accessToken as string
  }
  token = await register('clock_owner')
  outsiderToken = await register('clock_outsider')
  const settings = await api('PATCH', '/settings', {
    worldRoutinesEnabled: false, worldNeedsEnabled: false, worldNpcCustomers: false,
  })
  expect(settings.status).toBe(200)
})

afterAll(async () => {
  await app?.close()
  const { closeDb } = await import('../src/db')
  await closeDb()
  if (dataDir.startsWith(path.join(os.tmpdir(), 'nenochat-clock-api-'))) {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

it('现实时间是默认值，只有归属账号能操作，拒绝无效速率与现实时间跳转', async () => {
  await newWorld()
  const actual = await clock()
  expect(actual).toMatchObject({ mode: 'real', rate: 1, worldNow: actual.serverNow })
  expect((await api('GET', clockPath(), undefined, '')).status).toBe(401)
  expect((await api('GET', clockPath(), undefined, outsiderToken)).status).toBe(404)
  expect((await api('PATCH', clockPath(), { rate: 2 }, outsiderToken)).status).toBe(404)
  expect((await api('POST', clockPath() + '/jump', { hhmm: '12:00' }, outsiderToken)).status).toBe(404)
  expect((await api('PATCH', clockPath(), {})).status).toBe(400)
  expect((await api('PATCH', clockPath(), { rate: -1 })).status).toBe(400)
  expect((await api('POST', clockPath() + '/jump', { hhmm: '24:00' })).status).toBe(400)
  expect((await api('POST', clockPath() + '/jump', { hhmm: '12:00' })).status).toBe(409)
})

it('可暂停、改速率时保持连续、跳到下一次目标钟点，地图和提示词同用世界时钟', async () => {
  await newWorld()
  await freezeAt('2033-01-04T22:50')
  const frozen = await clock()
  expect(frozen).toMatchObject({ mode: 'virtual', rate: 0, hhmm: '22:50' })
  expect((await jump('22:50')).worldNow).toBe(frozen.worldNow)
  const next = await jump('08:15')
  expect(next).toMatchObject({ rate: 0, dayKey: '2033-01-05', hhmm: '08:15' })
  const map = (await api('GET', `/world/${worldId}`)).body.map
  expect(map.clock).toMatchObject({ dayKey: next.dayKey, hhmm: next.hhmm })

  const ownerId = (await sql('SELECT owner_id FROM worlds WHERE id = $1', [worldId]))[0].owner_id
  const { buildWorldContext } = await import('../src/services/world-service')
  const { getDb } = await import('../src/db')
  const context = await buildWorldContext(getDb(), { worldId, ownerId, actorId, reconcile: false })
  expect(context.clockLabel).toContain('08:15')

  const faster = (await api<{ clock: WorldClockSnapshot }>('PATCH', clockPath(), { rate: 4 })).body.clock
  expect(faster.worldNow).toBe(next.worldNow)
  const tick = await clock()
  expect(tick.worldNow - faster.worldNow).toBe((tick.serverNow - faster.serverNow) * 4)
  const back = (await api<{ clock: WorldClockSnapshot }>('PATCH', clockPath(), { mode: 'real' })).body.clock
  expect(back).toMatchObject({ mode: 'real', rate: 1, worldNow: back.serverNow })
})

it('整班跳过不建上班记录，跨日结薪只按真实在岗分钟，回现实不重复付钱', async () => {
  await newWorld()
  await freezeAt('2050-01-04T08:30')
  const [business] = await sql('SELECT id FROM world_businesses WHERE world_id = $1 ORDER BY id LIMIT 1', [worldId])
  await sql('UPDATE world_businesses SET balance = 5000 WHERE id = $1', [business.id])
  await sql(`INSERT INTO world_shifts
    (id, world_id, actor_id, business_id, job_id, job_title, weekdays, start_minute, end_minute, hourly_wage, active, created_at)
    VALUES ($1, $2, $3, $4, NULL, '时钟测试', '0,1,2,3,4,5,6', 540, 600, 120, 1, $5)`,
  ['clock-shift', worldId, actorId, business.id, Date.now()])
  await api('GET', `/world/${worldId}`)
  await jump('11:00')
  await api('GET', `/world/${worldId}`)
  expect(await sql('SELECT id FROM world_shift_sessions WHERE shift_id = $1', ['clock-shift'])).toHaveLength(0)

  const tomorrow = await jump('09:15')
  expect(tomorrow.dayKey).toBe('2050-01-05')
  await api('GET', `/world/${worldId}`)
  const [opened] = await sql('SELECT id, status FROM world_shift_sessions WHERE shift_id = $1', ['clock-shift'])
  expect(opened.status).toBe('open')
  await sql('UPDATE world_shift_sessions SET started_at = $1 WHERE id = $2', [Date.now() - 120_000, opened.id])
  await jump('10:01')
  await api('GET', `/world/${worldId}`)
  const [closed] = await sql('SELECT status, minutes, wage FROM world_shift_sessions WHERE id = $1', [opened.id])
  expect(closed).toMatchObject({ status: 'closed', minutes: 2, wage: 4 })
  await api('PATCH', clockPath(), { mode: 'real' })
  await api('GET', `/world/${worldId}`)
  expect(await sql('SELECT id FROM world_transactions WHERE actor_id = $1 AND kind = $2', [actorId, 'wage'])).toHaveLength(1)

  const duplicates = await sql(`SELECT idempotency_key FROM world_business_ledger WHERE world_id = $1
    GROUP BY idempotency_key HAVING count(*) > 1`, [worldId])
  expect(duplicates).toHaveLength(0)
})

it('商店按虚拟钟点营业；跳到开门时不会让冻结的需求时钟补跑', async () => {
  await newWorld()
  await freezeAt('2033-01-04T06:00')
  const [shop] = await sql(`SELECT b.id, b.location_id, p.id AS product_id FROM world_businesses b
    JOIN world_products p ON p.business_id = b.id WHERE b.world_id = $1 AND b.biz_key = 'riverside_cafe'
    AND p.on_sale = 1 ORDER BY p.id LIMIT 1`, [worldId])
  expect(shop).toBeTruthy()
  await sql('UPDATE world_businesses SET open_minute = 480, close_minute = 1200 WHERE id = $1', [shop.id])
  await api('POST', `/world/${worldId}/move`, { locationId: shop.location_id })

  async function buy(clientNonce: string) {
    return (await api('POST', `/world/${worldId}/purchase`, {
      clientNonce, businessId: shop.id, productId: shop.product_id, quantity: 1,
    })).body.result
  }
  expect(await buy('clock-before-open')).toMatchObject({ ok: false, reason: 'closed' })
  const { needsNow } = await import('../src/services/world-clock')
  const [before] = await sql('SELECT * FROM worlds WHERE id = $1', [worldId])
  const beforeNeeds = needsNow(before, Number(before.clock_anchor_real) + 120_000)
  await jump('08:15')
  const [after] = await sql('SELECT * FROM worlds WHERE id = $1', [worldId])
  expect(needsNow(after, Number(after.clock_anchor_real) + 120_000)).toBe(beforeNeeds)
  expect(await buy('clock-after-open')).toMatchObject({ ok: true, quantity: 1 })

  await api('PATCH', clockPath(), { rate: 2 })
  const [resumed] = await sql('SELECT * FROM worlds WHERE id = $1', [worldId])
  expect(needsNow(resumed, Number(resumed.clock_anchor_real))).toBe(beforeNeeds)
  expect(needsNow(resumed, Number(resumed.clock_anchor_real) + 120_000)).toBe(beforeNeeds + 240_000)
})


it('跳时预告只读并按配置展示营业和排班变化，目标与跳时一致', async () => {
  await newWorld()
  await freezeAt('2033-01-04T06:00')
  const [shop] = await sql("SELECT id FROM world_businesses WHERE world_id = $1 AND biz_key = 'riverside_cafe'", [worldId])
  await sql('UPDATE world_businesses SET open_minute = 480, close_minute = 1200 WHERE id = $1', [shop.id])
  await sql(`INSERT INTO world_shifts
    (id, world_id, actor_id, business_id, job_id, job_title, weekdays, start_minute, end_minute, hourly_wage, active, created_at)
    VALUES ($1, $2, $3, $4, NULL, '测试', '0,1,2,3,4,5,6', 540, 600, 100, 1, $5)`,
  ['preview-shift', worldId, actorId, shop.id, Date.now()])
  const before = await sql('SELECT * FROM worlds WHERE id = $1', [worldId])
  const sessions = await sql('SELECT * FROM world_shift_sessions WHERE world_id = $1', [worldId])
  const transactions = await sql('SELECT * FROM world_transactions WHERE world_id = $1', [worldId])
  const url = clockPath() + '/preview?hhmm=11%3A00'
  expect((await api('GET', url, undefined, '')).status).toBe(401)
  expect((await api('GET', url, undefined, outsiderToken)).status).toBe(404)
  expect((await api('GET', clockPath() + '/preview?hhmm=25%3A00')).status).toBe(400)
  const result = await api('GET', url)
  expect(result.status).toBe(200)
  expect(result.body.preview.target).toMatchObject({ dayKey: '2033-01-04', hhmm: '11:00' })
  expect(result.body.preview.changes.join(' ')).toContain('开门')
  expect(result.body.preview.changes.join(' ')).toContain('排班预定')
  expect(result.body.preview.changes.join(' ')).toContain('结束班次')
  expect(await sql('SELECT * FROM worlds WHERE id = $1', [worldId])).toEqual(before)
  expect(await sql('SELECT * FROM world_shift_sessions WHERE world_id = $1', [worldId])).toEqual(sessions)
  expect(await sql('SELECT * FROM world_transactions WHERE world_id = $1', [worldId])).toEqual(transactions)
  expect((await jump('11:00')).worldNow).toBe(result.body.preview.target.timestamp)
})

it('夏令时缺失钟点的预告与实际跳时采用相同目标', async () => {
  await newWorld()
  await freezeAt('2033-01-04T06:00')
  await sql('UPDATE worlds SET tz = $1, clock_anchor_virtual = $2 WHERE id = $3',
    ['America/New_York', Date.parse('2026-03-08T06:30:00Z'), worldId])
  const result = await api('GET', clockPath() + '/preview?hhmm=02%3A30')
  expect(result.status).toBe(200)
  expect(result.body.preview.target).toMatchObject({ dayKey: '2026-03-08', hhmm: '03:00' })
  expect((await jump('02:30')).worldNow).toBe(result.body.preview.target.timestamp)
})

it('消息在写入时定格绑定世界时间，跳时与调速可区分且客户端不可伪造', async () => {
  await newWorld()
  await freezeAt('2033-01-04T22:50')
  const provider = await api('POST', '/ai/providers', { name: '时间测试', baseUrl: 'https://example.com/v1', model: 'test' })
  expect(provider.status).toBe(200)
  const persona = await api('POST', '/ai/personas', { name: '时间角色', systemPrompt: '你好' })
  expect(persona.status).toBe(200)
  const conv = await api('POST', '/ai/conversations', { personaId: persona.body.persona.id, providerId: provider.body.provider.id })
  expect(conv.status).toBe(200)
  const conversationId = conv.body.conversation.id
  await sql('UPDATE ai_sessions SET world_id = $1 WHERE conversation_id = $2', [worldId, conversationId])
  const sent = await api('POST', '/messages', { conversationId, clientNonce: 'clock-test-1', type: 'text', content: '你好', meta: { worldTime: { worldId: 'forged' } } })
  expect(sent.status).toBe(200)
  const first = sent.body.message.meta.worldTime
  expect(first).toMatchObject({ worldId, dayKey: '2033-01-04', hhmm: '22:50', jump: 0 })
  const { appendSystemMessage } = await import('../src/services/message-service')
  const { getDb } = await import('../src/db')
  const actor = await appendSystemMessage(getDb(), { conversationId, senderType: 'actor' as any, type: 'text' as any, content: '你好', meta: { actor: { id: actorId, name: '人物' } } })
  expect(actor.meta?.worldTime).toEqual(first)
  await api('PATCH', clockPath(), { rate: 1 })
  await api('PATCH', clockPath(), { rate: 0 })
  expect((await sql('SELECT clock_jump_version FROM worlds WHERE id = $1', [worldId]))[0].clock_jump_version).toBe(0)
  await jump('01:00')
  const next = await api('POST', '/messages', { conversationId, clientNonce: 'clock-test-2', type: 'text', content: '之后' })
  expect(next.body.message.meta.worldTime).toMatchObject({ dayKey: '2033-01-05', hhmm: '01:00', jump: 1, boundary: 'jump' })
  await jump('01:00') // same minute is a no-op
  expect((await sql('SELECT clock_jump_version FROM worlds WHERE id = $1', [worldId]))[0].clock_jump_version).toBe(1)
  await sql('UPDATE worlds SET clock_anchor_virtual = clock_anchor_virtual + $1 WHERE id = $2', [86400000, worldId])
  const day = await api('POST', '/messages', { conversationId, clientNonce: 'clock-test-day', type: 'text', content: '新的一天' })
  expect(day.body.message.meta.worldTime).toMatchObject({ dayKey: '2033-01-06', jump: 1, boundary: 'day' })
  const history = await api('GET', `/conversations/${conversationId}/messages`)
  expect(history.body.messages.find((m: any) => m.id === sent.body.message.id).meta.worldTime).toEqual(first)
  await api('PATCH', clockPath(), { mode: 'real' })
  const real = await api('POST', '/messages', { conversationId, clientNonce: 'clock-test-3', type: 'text', content: '现实' })
  expect(real.body.message.meta?.worldTime).toBeUndefined()
  await api('PATCH', clockPath(), { mode: 'virtual' })
  await api('PATCH', '/settings', { nenoWorldEnabled: false })
  try {
    const disabled = await api('POST', '/messages', { conversationId, clientNonce: 'clock-test-disabled', type: 'text', content: '功能已关闭' })
    expect(disabled.status).toBe(200)
    expect(disabled.body.message.meta?.worldTime).toBeUndefined()
  } finally {
    await api('PATCH', '/settings', { nenoWorldEnabled: true })
  }
})

it('地图仅向世界所有者返回用户及所属角色头像', async () => {
  await newWorld()
  const [world] = await sql('SELECT owner_id FROM worlds WHERE id = $1', [worldId])
  await sql('UPDATE users SET avatar_url = $1 WHERE id = $2', ['/files/user.png', world.owner_id])
  await sql(`INSERT INTO ai_personas (id, owner_id, name, system_prompt, avatar_url, created_at, updated_at)
    VALUES ($1, $2, $3, $4, $5, $6, $6)`, ['map-avatar-persona', world.owner_id, '角色', '', '/files/persona.png', Date.now()])
  await sql(`INSERT INTO world_actors (id, world_id, owner_id, kind, name, persona_id, created_at, updated_at)
    VALUES ($1, $2, $3, 'ai', '角色', $4, $5, $5)`, ['map-avatar-actor', worldId, world.owner_id, 'map-avatar-persona', Date.now()])
  const response = await api('GET', `/world/${worldId}`)
  expect(response.status).toBe(200)
  expect(response.body.map.actors.find((actor: any) => actor.id === actorId).avatarUrl).toBe('/files/user.png')
  expect(response.body.map.actors.find((actor: any) => actor.id === 'map-avatar-actor').avatarUrl).toBe('/files/persona.png')
  expect(response.body.map.actors.filter((actor: any) => actor.kind === 'npc').every((actor: any) => actor.avatarUrl === null)).toBe(true)
  expect((await api('GET', `/world/${worldId}`, undefined, outsiderToken)).status).toBe(404)
  expect((await api('GET', `/world/${worldId}`, undefined, '')).status).toBe(401)
})


it('住房接口隔离世界并保存租住、自有与明确未分配，旧住所不推断产权', async () => {
  await newWorld()
  const initial = (await api('GET', `/world/${worldId}`)).body.map
  const home = initial.locations.find((l: any) => l.kind === 'home')
  const publicLocation = initial.locations.find((l: any) => l.kind !== 'home')
  const person = initial.actors.find((a: any) => a.id === actorId)
  expect(person.housingTenure).toBeNull()
  const path = `/world/${worldId}/actors/${actorId}/housing`
  const rented = { homeLocationId: home.id, tenure: 'rented', rent: 0, rentPeriod: 'monthly' }
  expect((await api('PATCH', path, rented, '')).status).toBe(401)
  expect((await api('PATCH', path, rented, outsiderToken)).status).toBe(404)
  expect((await api('PATCH', path, { ...rented, homeLocationId: publicLocation.id })).status).toBe(400)
  expect((await api('PATCH', path, { ...rented, rent: -1 })).status).toBe(400)
  expect((await api('PATCH', path, { ...rented, rentPeriod: null })).status).toBe(400)
  const before = await sql('SELECT count(*)::int AS count FROM world_transactions WHERE world_id = $1', [worldId])
  expect((await api('PATCH', path, rented)).status).toBe(200)
  let updated = (await api('GET', `/world/${worldId}`)).body.map.actors.find((a: any) => a.id === actorId)
  expect(updated).toMatchObject({ homeLocationId: home.id, housingTenure: 'rented', housingRent: 0, housingRentPeriod: 'monthly' })
  expect((await api('PATCH', path, { homeLocationId: home.id, tenure: 'owned', rent: null, rentPeriod: null })).status).toBe(200)
  expect((await api('PATCH', path, { homeLocationId: null, tenure: null, rent: null, rentPeriod: null })).status).toBe(200)
  updated = (await api('GET', `/world/${worldId}`)).body.map.actors.find((a: any) => a.id === actorId)
  expect(updated).toMatchObject({ homeLocationId: null, housingTenure: null, housingRent: null })
  expect(await sql('SELECT count(*)::int AS count FROM world_transactions WHERE world_id = $1', [worldId])).toEqual(before)
})


it('旧数据库快照应用住房迁移保留已有住所，不推断产权或租金', async () => {
  await newWorld()
  const home = (await sql("SELECT id FROM world_locations WHERE world_id = $1 AND kind = 'home' LIMIT 1", [worldId]))[0]
  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  try {
    await client.query('BEGIN')
    await client.query('UPDATE world_actors SET home_location_id = $1 WHERE id = $2', [home.id, actorId])
    await client.query('ALTER TABLE world_actors DROP COLUMN housing_tenure, DROP COLUMN housing_rent, DROP COLUMN housing_rent_period, DROP COLUMN housing_configured')
    const migration = readFileSync(new URL('../src/db/migrations/0091_world_actor_housing.sql', import.meta.url), 'utf8')
    await client.query(migration)
    const row = (await client.query('SELECT home_location_id, housing_tenure, housing_rent, housing_rent_period, housing_configured FROM world_actors WHERE id = $1', [actorId])).rows[0]
    expect(row).toEqual({ home_location_id: home.id, housing_tenure: null, housing_rent: null, housing_rent_period: null, housing_configured: 0 })
  } finally {
    await client.query('ROLLBACK')
    await client.end()
  }
})
