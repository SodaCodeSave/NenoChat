import { testDatabaseUrl } from './helpers/pg'
import { Client } from 'pg'
import { mkdtempSync, rmSync } from 'node:fs'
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

it('个人计划按世界时钟定日，仅本人可确认和取消', async () => {
  await newWorld()
  await freezeAt('2026-06-01T23:30')
  const base = `/world/${worldId}/appointments`
  expect((await api('POST', base, { title: '散步', hhmm: '25:00' })).status).toBe(400)
  const preview = await api('GET', `${base}/preview?hhmm=01%3A00`)
  expect(preview.body).toMatchObject({ targetAt: Date.parse('2026-06-02T01:00:00+08:00'), tz: 'Asia/Shanghai' })
  const created = await api('POST', base, { title: '散步', hhmm: '01:00' })
  expect(created.status).toBe(200)
  expect(created.body).toMatchObject({ status: 'draft', tz: 'Asia/Shanghai', targetAt: Date.parse('2026-06-02T01:00:00+08:00') })
  const id = created.body.id
  expect((await api('GET', base, undefined, outsiderToken)).status).toBe(404)
  expect((await api('POST', `${base}/${id}/confirm`, {}, outsiderToken)).status).toBe(404)
  expect((await api('GET', base)).body.appointments[0]).toMatchObject({ status: 'draft', due: false })
  expect((await api('POST', `${base}/${id}/confirm`, {})).status).toBe(200)
  await sql('UPDATE worlds SET clock_anchor_virtual = $1 WHERE id = $2', [Date.parse('2026-06-02T01:00:00+08:00'), worldId])
  expect((await api('GET', base)).body.appointments[0]).toMatchObject({ status: 'confirmed', due: true })
  expect((await api('POST', `${base}/${id}/complete`, {}, outsiderToken)).status).toBe(404)
  expect((await api('POST', `${base}/${id}/complete`, {})).status).toBe(200)
  expect((await api('GET', base)).body.appointments[0]).toMatchObject({ completed: true, due: false })
  expect((await api('PATCH', `${base}/${id}`, { hhmm: '02:00' })).status).toBe(404)
  expect((await api('POST', `${base}/${id}/complete`, {})).status).toBe(404)
})


it('邀约只允许对应角色在用户回合回应，只有接受后才到期', async () => {
  await newWorld()
  await freezeAt('2026-06-01T10:00')
  const base = `/world/${worldId}/appointments`
  const [{ owner_id: ownerId }] = await sql('SELECT owner_id FROM worlds WHERE id = $1', [worldId])
  for (const id of ['invite-ai-a', 'invite-ai-b']) {
    await sql("INSERT INTO world_actors (id, world_id, owner_id, kind, name, created_at, updated_at) VALUES ($1, $2, $3, 'ai', $1, 0, 0)", [id, worldId, ownerId])
  }
  const created = await api('POST', base, { title: '见面', hhmm: '11:00', invitedActorId: 'invite-ai-a' })
  expect(created.status).toBe(200)
  const id = created.body.id
  const { getDb } = await import('../src/db')
  const { buildWorldToolset } = await import('../src/services/world-tools')
  const { buildWorldContext } = await import('../src/services/world-service')
  const tool = (actor: string, allow: boolean) => buildWorldToolset({ db: getDb(), ownerId, worldId, actorId: actor, userActorId: actorId, generationKey: 'test', allowAppointmentResponse: allow })
  const respond = (actor: string, allow = true) => tool(actor, allow).call('respond_to_appointment', JSON.stringify({ appointmentId: id, response: 'accepted' }))
  expect(await respond('invite-ai-a')).toContain('无法')
  expect((await api('POST', `${base}/${id}/confirm`, {})).status).toBe(200)
  expect((await buildWorldContext(getDb(), { ownerId, worldId, actorId: 'invite-ai-a', budgetTokens: 700, reconcile: false, includeAppointmentInvites: true })).text).toContain(id)
  expect((await buildWorldContext(getDb(), { ownerId, worldId, actorId: 'invite-ai-b', budgetTokens: 700, reconcile: false, includeAppointmentInvites: true })).text).not.toContain(id)
  expect(await respond('invite-ai-b')).toContain('无法')
  expect(await respond('invite-ai-a', false)).toContain('无法')
  await sql('UPDATE worlds SET clock_anchor_virtual = $1 WHERE id = $2', [Date.parse('2026-06-01T11:00:00+08:00'), worldId])
  expect((await api('GET', base)).body.appointments[0]).toMatchObject({ response: 'pending', due: false, expired: true })
  expect(await respond('invite-ai-a')).toContain('无法')
  await sql('UPDATE worlds SET clock_anchor_virtual = $1 WHERE id = $2', [Date.parse('2026-06-01T10:00:00+08:00'), worldId])
  expect(await respond('invite-ai-a')).toContain('已接受')
  await sql('UPDATE worlds SET clock_anchor_virtual = $1 WHERE id = $2', [Date.parse('2026-06-01T11:00:00+08:00'), worldId])
  expect((await api('GET', base)).body.appointments[0]).toMatchObject({ response: 'accepted', due: true })
  expect((await api('PATCH', `${base}/${id}`, { hhmm: '12:00' }, outsiderToken)).status).toBe(404)
  expect((await api('PATCH', `${base}/${id}`, { hhmm: '25:00' })).status).toBe(400)
  const rescheduled = await api('PATCH', `${base}/${id}`, { hhmm: '12:00' })
  expect(rescheduled.status).toBe(200)
  const newId = rescheduled.body.id
  expect(newId).not.toBe(id)
  expect((await api('GET', base)).body.appointments[0]).toMatchObject({ id: newId, status: 'draft', response: 'pending', due: false, targetAt: Date.parse('2026-06-01T12:00:00+08:00') })
  expect(await respond('invite-ai-a')).toContain('无法')
  expect((await api('POST', `${base}/${newId}/confirm`, {})).status).toBe(200)
  expect(await respond('invite-ai-a')).toContain('无法')
  expect((await api('GET', base)).body.appointments[0]).toMatchObject({ status: 'confirmed', response: 'pending', due: false })
  await sql('UPDATE world_appointments SET response = $1 WHERE id = $2', ['declined', newId])
  expect((await api('GET', base)).body.appointments[0]).toMatchObject({ response: 'declined', due: false })
})


it('聊天只能创建一份未确认邀约草稿，不会替用户接受', async () => {
  await newWorld()
  await freezeAt('2026-06-01T10:00')
  const [{ owner_id: ownerId }] = await sql('SELECT owner_id FROM worlds WHERE id = $1', [worldId])
  await sql("INSERT INTO world_actors (id, world_id, owner_id, kind, name, created_at, updated_at) VALUES ($1, $2, $3, 'ai', $1, 0, 0)", ['draft-ai', worldId, ownerId])
  const { getDb } = await import('../src/db')
  const { buildWorldToolset } = await import('../src/services/world-tools')
  const tool = buildWorldToolset({ db: getDb(), ownerId, worldId, actorId: 'draft-ai', userActorId: null, generationKey: 'draft-turn', companionCanLead: true, allowAppointmentDraft: true, allowAppointmentResponse: true })
  const args = JSON.stringify({ title: '河岸咖啡见面', hhmm: '19:00' })
  expect(tool.tools.some(({ function: fn }) => fn.name === 'draft_appointment')).toBe(true)
  expect(await tool.call('draft_appointment', args)).toContain('草稿')
  expect(await tool.call('draft_appointment', args)).toContain('草稿')
  const plans = (await api('GET', '/world/' + worldId + '/appointments')).body.appointments
  expect(plans).toHaveLength(1)
  expect(plans[0]).toMatchObject({ status: 'draft', invitedActorId: 'draft-ai', response: 'pending', due: false })
  expect(await tool.call('respond_to_appointment', JSON.stringify({ appointmentId: plans[0].id, response: 'accepted' }))).toContain('无法')
})


it('约定只属于指定世界与角色，拒绝和撤回后不再进入上下文', async () => {
  await newWorld()
  const base = `/world/${worldId}/agreements`
  const [{ owner_id: ownerId }] = await sql('SELECT owner_id FROM worlds WHERE id = $1', [worldId])
  for (const id of ['agreement-ai-a', 'agreement-ai-b']) await sql("INSERT INTO world_actors (id, world_id, owner_id, kind, name, created_at, updated_at) VALUES ($1, $2, $3, 'ai', $1, 0, 0)", [id, worldId, ownerId])
  expect((await api('POST', base, { actorId, kind: 'ritual', text: '散步' })).status).toBe(404)
  expect((await api('POST', base, { actorId: 'invite-ai-a', kind: 'ritual', text: '散步' })).status).toBe(404)
  expect((await api('POST', base, { actorId: 'agreement-ai-a', kind: 'ritual', text: '散步' }, outsiderToken)).status).toBe(404)
  expect((await api('GET', base, undefined, outsiderToken)).status).toBe(404)
  const created = await api('POST', base, { actorId: 'agreement-ai-a', kind: 'ritual', text: '晚间散步' })
  expect(created.status).toBe(200)
  const id = created.body.id
  const { getDb } = await import('../src/db')
  const { buildWorldToolset } = await import('../src/services/world-tools')
  const { buildWorldContext } = await import('../src/services/world-service')
  const tool = (actor: string, allow: boolean) => buildWorldToolset({ db: getDb(), ownerId, worldId, actorId: actor, userActorId: actorId, generationKey: 'agreement-test', companionCanLead: true, allowAppointmentResponse: allow })
  const context = async (actor: string, allow = true) => (await buildWorldContext(getDb(), { ownerId, worldId, actorId: actor, budgetTokens: 700, reconcile: false, includeAppointmentInvites: allow })).text
  const respond = (actor: string, allow: boolean, response: string) => tool(actor, allow).call('respond_to_world_agreement', JSON.stringify({ agreementId: id, response }))
  expect(await context('agreement-ai-a')).toContain(id)
  expect(await context('agreement-ai-b')).not.toContain('晚间散步')
  expect(await context('agreement-ai-a', false)).not.toContain('晚间散步')
  expect(tool('agreement-ai-a', false).tools.some(({ function: fn }) => fn.name === 'respond_to_world_agreement')).toBe(false)
  expect(await respond('agreement-ai-b', true, 'accepted')).toContain('无法')
  expect(await respond('agreement-ai-a', false, 'accepted')).toContain('无法')
  expect(await respond('agreement-ai-a', true, 'declined')).toContain('已拒绝')
  expect(await context('agreement-ai-a')).not.toContain('晚间散步')
  expect(await respond('agreement-ai-a', true, 'accepted')).toContain('无法')
  const accepted = await api('POST', base, { actorId: 'agreement-ai-a', kind: 'preference', text: '安静交谈' })
  const acceptedId = accepted.body.id
  expect(await tool('agreement-ai-a', true).call('respond_to_world_agreement', JSON.stringify({ agreementId: acceptedId, response: 'accepted' }))).toContain('已接受')
  expect(await context('agreement-ai-a')).toContain('安静交谈')
  expect(await context('agreement-ai-b')).not.toContain('安静交谈')
  expect((await api('POST', `${base}/${acceptedId}/revoke`, {}, outsiderToken)).status).toBe(404)
  expect((await api('POST', `${base}/${acceptedId}/revoke`, {})).status).toBe(200)
  expect(await context('agreement-ai-a')).not.toContain('安静交谈')
  expect((await api('GET', base)).body.agreements.find((a: any) => a.id === acceptedId).response).toBe('revoked')
})

it('real clock previews the same next occurrence used by creation', async () => {
  await newWorld()
  const base = `/world/${worldId}/appointments`
  const preview = await api('GET', `${base}/preview?hhmm=23%3A59`)
  expect(preview.status).toBe(200)
  const created = await api('POST', base, { title: '真实时间', hhmm: '23:59' })
  expect(created.status).toBe(200)
  expect(created.body.targetAt).toBe(preview.body.targetAt)
})

it('拒绝在有效预览跨过世界时间边界后静默改到次日', async () => {
  await newWorld()
  await freezeAt('2026-06-01T10:00')
  const base = `/world/${worldId}/appointments`
  const created = await api('POST', base, { title: '现有计划', hhmm: '12:00' })
  expect(created.status).toBe(200)
  const preview = await api('GET', `${base}/preview?hhmm=10%3A01`)
  expect(preview.status).toBe(200)
  await freezeAt('2026-06-01T10:02')
  const payload = { hhmm: '10:01', expectedTargetAt: preview.body.targetAt }
  expect((await api('POST', base, { ...payload, title: '不应创建' })).status).toBe(409)
  expect((await api('PATCH', `${base}/${created.body.id}`, payload)).status).toBe(409)
  expect((await api('GET', base)).body.appointments).toMatchObject([{ id: created.body.id, title: '现有计划', targetAt: created.body.targetAt }])
})
