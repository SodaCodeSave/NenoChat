import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
const dir = mkdtempSync(path.join(tmpdir(), 'property-test-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'
let app: FastifyInstance
beforeAll(async () => { const { buildApp } = await import('../src/app'); app = await buildApp(); await app.ready() })
afterAll(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }) })
it('charges once, restricts the proposal to the assigned actor, and opens only on confirmation', async () => {
  const request = (method: 'GET' | 'POST', url: string, token?: string, payload?: unknown, headers: Record<string, string> = {}) => app.inject({ method, url: `/api/v1${url}`, headers: token ? { authorization: `Bearer ${token}`, ...headers } : headers, payload })
  const registered = await request('POST', '/auth/register', undefined, { username: 'property_owner', password: 'pass12345', displayName: 'Owner', device: { id: 'property-device', name: 'test', platform: 'win32', appVersion: '1' } })
  const token = registered.json().tokens.accessToken
  const created = await request('POST', '/world', token, {})
  const worldId = created.json().worldId
  const { getDb, one, run } = await import('../src/db')
  const db = getDb()
  const owner = await one<{ owner_id: string }>(db, 'SELECT owner_id FROM worlds WHERE id = ?', [worldId])
  const place = await one<{ id: string }>(db, 'SELECT id FROM world_locations WHERE world_id = ? AND id NOT IN (SELECT location_id FROM world_businesses WHERE world_id = ?) LIMIT 1', [worldId, worldId])
  await run(db, "UPDATE world_locations SET property_mode = 'rent', property_amount = 10, property_period = 'monthly' WHERE id = ?", [place!.id])
  await run(db, "INSERT INTO world_actors (id, world_id, owner_id, kind, name, created_at, updated_at) VALUES ('shop-ai', ?, ?, 'ai', 'Shop AI', 0, 0)", [worldId, owner!.owner_id])
  const walletBefore = await one<{ balance: number }>(db, "SELECT w.balance FROM world_wallets w JOIN world_actors a ON a.id = w.actor_id WHERE a.world_id = ? AND a.kind = 'user'", [worldId])
  expect((await request('GET', `/world/${worldId}/properties`)).statusCode).toBe(401)
  const listed = await request('GET', `/world/${worldId}/properties`, token)
  expect(listed.json().properties.some((p: { id: string }) => p.id === place!.id)).toBe(true)
  expect((await request('POST', `/world/${worldId}/properties/${place!.id}/claim`, token, { actorId: 'shop-ai' })).statusCode).toBe(400)
  const locator = '/world/' + worldId + '/properties/' + place!.id + '/claim'
  const listing = (await request('GET', '/world/' + worldId + '/properties', token)).json().properties.find((row: { id: string }) => row.id === place!.id)
  const expected = { mode: listing.mode, amount: listing.amount, period: listing.period }
  expect((await request('POST', locator, token, { actorId: 'shop-ai', confirm: true, expected: { ...expected, amount: expected.amount + 1 } })).statusCode).toBe(409)
  const results = await Promise.all([1, 2].map(() => request('POST', `/world/${worldId}/properties/${place!.id}/claim`, token, { actorId: 'shop-ai', confirm: true, expected })))
  expect(results.map(r => r.statusCode)).toEqual([200, 200])
  const claimId = results[0]!.json().id
  expect(results[1]!.json().id).toBe(claimId)
  const walletAfter = await one<{ balance: number }>(db, "SELECT w.balance FROM world_wallets w JOIN world_actors a ON a.id = w.actor_id WHERE a.world_id = ? AND a.kind = 'user'", [worldId])
  expect(walletAfter!.balance).toBe(walletBefore!.balance - 10)
  const renewalUrl = `/world/${worldId}/property-claims/${claimId}/renew`
  const initialClaim = (await request('GET', `/world/${worldId}/properties`, token)).json().claims[0]
  expect(initialClaim.leaseEndAt).toBeGreaterThan(Date.now() + 29 * 86400000)
  expect((await request('POST', renewalUrl, token, { expected: { amount: 10, leaseEndAt: initialClaim.leaseEndAt } })).statusCode).toBe(400)
  const renewal = { confirm: true, expected: { amount: 10, leaseEndAt: initialClaim.leaseEndAt } }
  const renewed = await Promise.all([request('POST', renewalUrl, token, renewal), request('POST', renewalUrl, token, renewal)])
  expect(renewed.map(r => r.statusCode).sort()).toEqual([200, 409])
  expect(renewed.find(r => r.statusCode === 200)!.json().leaseEndAt).toBe(initialClaim.leaseEndAt + 30 * 86400000)
  expect((await one<{ balance: number }>(db, "SELECT w.balance FROM world_wallets w JOIN world_actors a ON a.id = w.actor_id WHERE a.world_id = ? AND a.kind = 'user'", [worldId]))!.balance).toBe(walletBefore!.balance - 20)
  await run(db, 'UPDATE world_property_claims SET lease_end_at = NULL WHERE id = ?', [claimId])
  expect((await request('GET', `/world/${worldId}/properties`, token)).json().claims[0].leaseEndAt).toBeNull()
  expect((await request('POST', renewalUrl, token, { confirm: true, expected: { amount: 11, leaseEndAt: null } })).statusCode).toBe(409)
  expect((await request('POST', renewalUrl, token, { confirm: true, expected: { amount: 10, leaseEndAt: null } })).statusCode).toBe(200)
  await run(db, 'UPDATE world_property_claims SET lease_end_at = 1 WHERE id = ?', [claimId])
  expect((await request('POST', `/world/${worldId}/property-claims/${claimId}/open`, token, { confirm: true })).statusCode).toBe(409)
  const { proposeShop } = await import('../src/services/world-property-business')
  const proposal = { name: 'Tea', kind: 'cafe', openMinute: 480, closeMinute: 1200, products: [{ name: 'Tea', kind: 'drink', price: 5 }] }
  await expect(proposeShop(db, worldId, owner!.owner_id, 'wrong-actor', claimId, proposal)).rejects.toThrow()
  await expect(proposeShop(db, worldId, owner!.owner_id, 'shop-ai', claimId, { ...proposal, products: [{ name: 'Tea', price: -1 }] })).rejects.toThrow()
  await proposeShop(db, worldId, owner!.owner_id, 'shop-ai', claimId, proposal)
  expect((await request('POST', `/world/${worldId}/property-claims/${claimId}/open`, token, {})).statusCode).toBe(400)
  expect((await request('POST', `/world/${worldId}/property-claims/${claimId}/open`, token, { confirm: true })).statusCode).toBe(409)
  expect((await request('POST', renewalUrl, token, { confirm: true, expected: { amount: 10, leaseEndAt: 1 } })).statusCode).toBe(200)
  const definitionUrl = '/world/' + worldId + '/definition'
  const beforeOpen = (await request('GET', definitionUrl, token)).json()
  const opened = await request('POST', `/world/${worldId}/property-claims/${claimId}/open`, token, { confirm: true })
  expect(opened.statusCode).toBe(200)
  expect((await request('POST', `/world/${worldId}/property-claims/${claimId}/open`, token, { confirm: true })).json().businessId).toBe(opened.json().businessId)
  const newKey = await one<{ biz_key: string }>(db, 'SELECT biz_key FROM world_businesses WHERE id = ?', [opened.json().businessId])
  expect(newKey!.biz_key.length).toBeLessThanOrEqual(40)
  await run(db, 'UPDATE world_businesses SET biz_key = ? WHERE id = ?', ['claim:' + claimId, opened.json().businessId])
  const afterOpen = (await request('GET', definitionUrl, token)).json()
  expect(afterOpen.revision).toBe(beforeOpen.revision + 1)
  const rejected = await request('PUT', definitionUrl, token, afterOpen.definition, { 'x-world-revision': String(beforeOpen.revision) })
  expect(rejected.statusCode, rejected.body).toBe(409)
  expect(await one(db, 'SELECT kind FROM world_businesses WHERE id = ?', [opened.json().businessId])).toEqual({ kind: 'cafe' })
  expect(await one(db, 'SELECT kind FROM world_locations WHERE id = ?', [place!.id])).toEqual({ kind: 'business' })
  expect(await one(db, 'SELECT kind FROM world_products WHERE business_id = ? AND price = 5', [opened.json().businessId])).toEqual({ kind: 'drink' })
})
