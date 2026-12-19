import { testDatabaseUrl } from './helpers/pg'
import { Client } from 'pg'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { WorldClockSnapshot } from '@nenochat/shared'

const dataDir = mkdtempSync(path.join(os.tmpdir(), 'nenochat-household-api-'))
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
  token = await register('household_owner')
  outsiderToken = await register('household_outsider')
  const settings = await api('PATCH', '/settings', {
    worldRoutinesEnabled: false, worldNeedsEnabled: false, worldNpcCustomers: false,
  })
  expect(settings.status).toBe(200)
})

afterAll(async () => {
  await app?.close()
  const { closeDb } = await import('../src/db')
  await closeDb()
  if (dataDir.startsWith(path.join(os.tmpdir(), 'nenochat-household-api-'))) {
    rmSync(dataDir, { recursive: true, force: true })
  }
})


it('同住邀请验证归属、角色回应与物品守恒', async () => {
  await newWorld()
  const [{ owner_id: ownerId }] = await sql('SELECT owner_id FROM worlds WHERE id = $1', [worldId])
  await sql("INSERT INTO world_locations (id, world_id, loc_key, name, kind) VALUES ('household-home', $1, 'household-home', '小屋', 'home'), ('household-old', $1, 'household-old', '旧居', 'home'), ('household-new', $1, 'household-new', '新居', 'home'), ('household-away', $1, 'household-away', '远处', 'public')", [worldId])
  await sql("UPDATE world_actors SET home_location_id = 'household-home', housing_tenure = 'owned' WHERE id = $1", [actorId])
  await sql("INSERT INTO world_actors (id, world_id, owner_id, kind, name, location_id, created_at, updated_at) VALUES ('household-ai', $1, $2, 'ai', '小林', 'household-away', 0, 0), ('household-other', $1, $2, 'ai', '其他', 'household-away', 0, 0)", [worldId, ownerId])
  await sql("UPDATE world_actors SET home_location_id = 'household-old', housing_tenure = 'owned' WHERE id = 'household-ai'")
  await sql("INSERT INTO world_inventory (actor_id, item_key, name, kind, quantity, updated_at) VALUES ($1, 'flower', '花', 'gift', 3, 0)", [actorId])
  const base = `/world/${worldId}/households`
  const body = { homeId: 'household-home', playerId: actorId, actorId: 'household-ai' }
  expect((await api('POST', base, body, outsiderToken)).status).toBe(404)
  expect((await api('POST', base, { ...body, homeId: 'household-away' })).status).toBe(404)
  const created = await api('POST', base, body)
  expect(created.body.response).toBe('pending')
  const id = created.body.id
  const itemPath = `${base}/${id}/items`
  const put = { itemKey: 'flower', quantity: 2, storage: 'decoration', direction: 'put' }
  expect((await api('POST', itemPath, put)).status).toBe(404)
  const { getDb } = await import('../src/db')
  const { buildWorldToolset } = await import('../src/services/world-tools')
  const respond = (actor: string, allow = true) => buildWorldToolset({ db: getDb(), ownerId, worldId, actorId: actor, userActorId: actorId, generationKey: 'test', allowAppointmentResponse: allow }).call('respond_to_household', JSON.stringify({ householdId: id, response: 'accepted' }))
  expect(await respond('household-other')).toContain('无法')
  expect(await respond('household-ai', false)).toContain('无法')
  await sql("UPDATE world_actors SET housing_tenure = NULL WHERE id = $1", [actorId])
  expect(await respond('household-ai')).toContain('无法')
  await sql("UPDATE world_actors SET housing_tenure = 'owned' WHERE id = $1", [actorId])
  expect(await respond('household-ai')).toContain('已接受')
  expect((await sql("SELECT home_location_id, location_id FROM world_actors WHERE id = 'household-ai'"))[0]).toEqual({ home_location_id: 'household-home', location_id: 'household-away' })
  expect((await api('POST', itemPath, put, outsiderToken)).status).toBe(404)
  expect((await api('POST', itemPath, put)).status).toBe(200)
  expect((await api('POST', itemPath, put)).status).toBe(400)
  expect((await api('POST', itemPath, { ...put, quantity: 1, storage: 'locker' })).status).toBe(200)
  expect((await api('POST', itemPath, { ...put, quantity: 1, direction: 'take' })).status).toBe(200)
  expect((await api('POST', itemPath, { ...put, quantity: 1, storage: 'locker', direction: 'take' })).status).toBe(200)
  const inventory = await sql("SELECT quantity FROM world_inventory WHERE actor_id = $1 AND item_key = 'flower'", [actorId])
  const stored = await sql('SELECT storage, quantity FROM world_household_items WHERE household_id = $1', [id])
  expect(inventory[0].quantity).toBe(2)
  expect(stored).toEqual([{ storage: 'decoration', quantity: 1 }])
  expect((await api('POST', itemPath, { ...put, quantity: 1, storage: 'locker' })).status).toBe(200)
  const retirePath = `${base}/${id}/retire`
  expect((await api('POST', retirePath, { confirm: true, expected: 'accepted' }, outsiderToken)).status).toBe(404)
  const otherWorld = await api('POST', '/world', { name: '另一座测试镇' })
  expect(otherWorld.status).toBe(200)
  expect((await api('POST', `/world/${otherWorld.body.worldId}/households/${id}/retire`, { confirm: true, expected: 'accepted' })).status).toBe(404)
  expect((await api('POST', retirePath, { confirm: false, expected: 'accepted' })).status).toBe(400)
  const [ended, replay] = await Promise.all([api('POST', retirePath, { confirm: true, expected: 'accepted' }), api('POST', retirePath, { confirm: true, expected: 'accepted' })])
  expect([ended.body.response, replay.body.response]).toEqual(['ended', 'ended'])
  expect((await sql("SELECT quantity FROM world_inventory WHERE actor_id = $1 AND item_key = 'flower'", [actorId]))[0].quantity).toBe(3)
  expect(await sql('SELECT * FROM world_household_items WHERE household_id = $1', [id])).toEqual([])
  expect((await sql("SELECT home_location_id, housing_tenure, location_id FROM world_actors WHERE id = 'household-ai'"))[0]).toEqual({ home_location_id: 'household-old', housing_tenure: 'owned', location_id: 'household-away' })
  expect((await api('POST', itemPath, put)).status).toBe(404)
  const next = await api('POST', base, body)
  expect(next.body.id).not.toBe(id)
  const nextRetire = `${base}/${next.body.id}/retire`
  expect((await api('POST', nextRetire, { confirm: true, expected: 'pending' })).body.response).toBe('withdrawn')
  expect((await api('POST', nextRetire, { confirm: true, expected: 'pending' })).body.response).toBe('withdrawn')
  const staleResponse = await buildWorldToolset({ db: getDb(), ownerId, worldId, actorId: 'household-ai', userActorId: actorId, generationKey: 'test', allowAppointmentResponse: true }).call('respond_to_household', JSON.stringify({ householdId: next.body.id, response: 'accepted' }))
  expect(staleResponse).toContain('无法')
  const raceInvite = await api('POST', base, body)
  const raceId = raceInvite.body.id
  const raceRespond = () => buildWorldToolset({ db: getDb(), ownerId, worldId, actorId: 'household-ai', userActorId: actorId, generationKey: 'test', allowAppointmentResponse: true }).call('respond_to_household', JSON.stringify({ householdId: raceId, response: 'accepted' }))
  const [withdrawal, response] = await Promise.all([api('POST', `${base}/${raceId}/retire`, { confirm: true, expected: 'pending' }), raceRespond()])
  if (withdrawal.status === 200) {
    expect(withdrawal.body.response).toBe('withdrawn')
    expect(response).toContain('无法')
  } else {
    expect(withdrawal.status).toBe(409)
    expect(response).toContain('已接受')
    const [release, transfer] = await Promise.all([
      api('POST', `${base}/${raceId}/retire`, { confirm: true, expected: 'accepted' }),
      api('POST', `${base}/${raceId}/items`, { ...put, quantity: 1 }),
    ])
    expect(release.body.response).toBe('ended')
    expect([200, 404]).toContain(transfer.status)
    expect((await sql("SELECT quantity FROM world_inventory WHERE actor_id = $1 AND item_key = 'flower'", [actorId]))[0].quantity).toBe(3)
    expect(await sql('SELECT * FROM world_household_items WHERE household_id = $1', [raceId])).toEqual([])
  }
  const finalInvite = await api('POST', base, body)
  const finalId = finalInvite.body.id
  const finalRespond = await buildWorldToolset({ db: getDb(), ownerId, worldId, actorId: 'household-ai', userActorId: actorId, generationKey: 'test', allowAppointmentResponse: true }).call('respond_to_household', JSON.stringify({ householdId: finalId, response: 'accepted' }))
  expect(finalRespond).toContain('已接受')
  expect((await api('POST', `${base}/${finalId}/retire`, { confirm: true, expected: 'pending' })).status).toBe(409)
  await sql("UPDATE world_actors SET home_location_id = 'household-new' WHERE id = 'household-ai'")
  const [release, transfer] = await Promise.all([
    api('POST', `${base}/${finalId}/retire`, { confirm: true, expected: 'accepted' }),
    api('POST', `${base}/${finalId}/items`, { ...put, quantity: 1 }),
  ])
  expect(release.body.response).toBe('ended')
  expect([200, 404]).toContain(transfer.status)
  expect((await sql("SELECT quantity FROM world_inventory WHERE actor_id = $1 AND item_key = 'flower'", [actorId]))[0].quantity).toBe(3)
  expect(await sql('SELECT * FROM world_household_items WHERE household_id = $1', [finalId])).toEqual([])
  expect((await sql("SELECT home_location_id FROM world_actors WHERE id = 'household-ai'"))[0].home_location_id).toBe('household-new')
})
