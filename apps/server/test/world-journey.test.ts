import { testDatabaseUrl } from './helpers/pg'
import http from 'node:http'
import { Client } from 'pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import type { WorldChatScene, WorldClockSnapshot } from '@nenochat/shared'

const tempRoot = path.resolve(tmpdir())
const dataDir = mkdtempSync(path.join(tempRoot, 'nenochat-world-journey-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

const walk = '好呀，出去散步，你来带路吧。'
const order = '@林夏 请来一杯拿铁'
const closedOrder = '@林夏 还能再来一杯拿铁吗'
const goOn = '天快黑了，接下来听你的。'
type LlmMessage = { role: string; content: string | null }
type Actor = { id: string; name: string; locationId: string | null; isSelf: boolean }
type Location = { id: string; name: string; kind: string }
type Business = { id: string; key: string; name: string; locationId: string; products: Array<{ key: string; name: string; price: number; stock: number | null }> }
type MapView = { clock: { hhmm: string }; locations: Location[]; actors: Actor[]; businesses: Business[]; wallet: { balance: number } }
type ChatMessage = { content: string; senderType: string; meta?: { actor?: { id: string } } }

let app: FastifyInstance | undefined
let upstream: http.Server | undefined
let token = ''
let worldId = ''
let conversationId = ''
let companionId = ''
let baristaId = ''
const calls: Array<{ text: string; npc: boolean; tool: string | null }> = []
const usage = { prompt_tokens: 10, completion_tokens: 6, total_tokens: 16 }

function startMock(): Promise<number> {
  return new Promise((resolve) => {
    upstream = http.createServer((req, res) => {
      let raw = ''
      req.on('data', (chunk) => { raw += chunk })
      req.on('end', () => {
        const input = JSON.parse(raw) as { stream?: boolean; messages: LlmMessage[] }
        const text = input.messages.filter((row) => row.role === 'user').at(-1)?.content?.split(/\r?\n\r?\n/u).at(-1)?.trim() ?? ''
        const npc = input.messages.some((row) => row.role === 'system' && row.content?.includes('你现在是'))
        const tool = input.messages.filter((row) => row.role === 'tool').at(-1)?.content ?? null
        calls.push({ text, npc, tool })
        const command = !tool && text === walk
          ? { name: 'move_to_location', arguments: JSON.stringify({ locationName: '河岸咖啡' }) }
          : !tool && npc && [order, closedOrder].includes(text)
            ? { name: 'purchase_product', arguments: JSON.stringify({ productName: '拿铁', quantity: 1 }) }
            : null
        const answer = text === goOn
          ? '*我牵着你的手，把你带回了家。*'
          : text === walk ? '到了，进去坐会儿吧。'
            : npc ? (text === closedOrder ? '抱歉，已经打烊了。' : '给你，**拿铁**。')
              : '我陪你坐一会儿。'
        const toolCall = command
          ? { id: 'test-tool', type: 'function', function: command }
          : null
        if (input.stream) {
          const delta = toolCall ? { tool_calls: [{ ...toolCall, index: 0 }] } : { content: answer }
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta }], usage }) + '\n\ndata: [DONE]\n\n')
        } else {
          const message = toolCall
            ? { role: 'assistant', content: null, tool_calls: [toolCall] }
            : { role: 'assistant', content: answer }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ choices: [{ index: 0, message }], usage }))
        }
      })
    })
    upstream.listen(0, '127.0.0.1', () => resolve((upstream!.address() as AddressInfo).port))
  })
}

async function api<T>(method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown): Promise<T> {
  const response = await app!.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  })
  expect(response.statusCode, `${method} ${url}: ${response.body.slice(0, 220)}`).toBeLessThan(300)
  return response.json<T>()
}

async function sql(query: string, args: unknown[]) {
  const db = new Client({ connectionString: process.env.DATABASE_URL })
  await db.connect()
  try {
    return (await db.query(query, args)).rows
  } finally {
    await db.end()
  }
}

async function map(): Promise<MapView> {
  return (await api<{ map: MapView }>('GET', `/world/${worldId}`)).map
}

async function scene(): Promise<WorldChatScene> {
  const { scene } = await api<{ scene: WorldChatScene | null }>('GET', `/ai/sessions/${conversationId}/world/scene`)
  expect(scene?.worldId).toBe(worldId)
  return scene!
}

async function chat(): Promise<ChatMessage[]> {
  return (await api<{ messages: ChatMessage[] }>('GET', `/conversations/${conversationId}/messages?limit=50`)).messages
}

async function turn(text: string, nonce: string, actor?: string): Promise<void> {
  await api('POST', '/messages', {
    conversationId, clientNonce: nonce, type: 'text', content: text,
    ...(actor ? { meta: { actorMentions: [actor] } } : {}),
  })
  await api('POST', '/ai/generations', { conversationId, content: text, clientNonce: nonce })
}

beforeAll(async () => {
  const port = await startMock()
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()
  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    username: 'world_journey', password: 'journey-password', displayName: '小禾',
    device: { id: 'device-journey', name: '测试设备', platform: 'win32', appVersion: '0.1.0' },
  })
  token = reg.tokens.accessToken
  await api('PATCH', '/settings', {
    worldRoutinesEnabled: false, worldNeedsEnabled: false, worldNpcCustomers: false, worldGossip: false,
  })
  await api('PATCH', '/ai/settings', { streamEnabled: true, segmentEnabled: false })
  const created = await api<{ worldId: string }>('POST', '/world', { name: '散步小镇' })
  worldId = created.worldId
  const { provider } = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
    name: '本地替身', baseUrl: `http://127.0.0.1:${port}/v1`, model: 'stub-model', apiKey: 'sk-stub', keyLocation: 'server',
  })
  const { persona } = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
    name: '小柚', systemPrompt: '你是小柚，喜欢和用户一起散步。', replyStyle: 'chatty', defaultChatMode: 'roleplay',
  })
  const { conversation } = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
    personaId: persona.id, providerId: provider.id,
  })
  conversationId = conversation.id
  await api('PATCH', `/ai/conversations/${conversationId}/mode`, { chatMode: 'roleplay' })
  await api('POST', `/ai/sessions/${conversationId}/world`, { worldId })

  const first = await map()
  const cafe = first.businesses.find((row) => row.key === 'riverside_cafe')!
  const home = first.locations.find((row) => row.kind === 'home')!
  companionId = first.actors.find((row) => row.name === '小柚')!.id
  baristaId = first.actors.find((row) => row.name === '林夏')!.id
  const selfId = first.actors.find((row) => row.isSelf)!.id
  await sql('UPDATE world_shifts SET active = 0 WHERE actor_id = ANY($1::text[])', [[selfId, companionId, baristaId]])
  await sql("UPDATE world_actors SET location_id = $1, activity_kind = 'idle' WHERE id = ANY($2::text[])", [home.id, [selfId, companionId]])
  await sql("UPDATE world_actors SET location_id = $1, activity_kind = 'working' WHERE id = $2", [cafe.locationId, baristaId])
  await sql('UPDATE world_businesses SET open_minute = 0, close_minute = 0 WHERE id = $1', [cafe.id])
})

afterAll(async () => {
  if (app) {
    await app.close()
    const { closeDb } = await import('../src/db')
    await closeDb()
  }
  if (upstream) await new Promise<void>((resolve) => upstream!.close(() => resolve()))
  if (path.dirname(dataDir) === tempRoot && path.basename(dataDir).startsWith('nenochat-world-journey-')) {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

it('进入场景只让用户拜访角色，同地会话分离且重复请求不再移动', async () => {
  const initial = await map()
  const self = initial.actors.find((a) => a.isSelf)!
  const home = initial.locations.find((l) => l.kind === 'home')!
  const destination = initial.locations.find((l) => l.id !== home.id)!
  const provider = (await sql('SELECT provider_id FROM ai_sessions WHERE conversation_id = $1', [conversationId]))[0].provider_id
  const { persona } = await api<{ persona: { id: string } }>('POST', '/ai/personas', { name: '留在原地', systemPrompt: '朋友' })
  const { conversation } = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', { personaId: persona.id, providerId: provider })
  await api('POST', `/ai/sessions/${conversation.id}/world`, { worldId })
  await api('PATCH', `/ai/conversations/${conversation.id}/mode`, { chatMode: 'roleplay' })
  const other = (await sql('SELECT actor_id FROM ai_sessions WHERE conversation_id = $1', [conversation.id]))[0].actor_id
  await api('PATCH', `/ai/conversations/${conversationId}/mode`, { chatMode: 'daily' })
  const denied = await app!.inject({ method: 'PATCH', url: `/api/v1/ai/conversations/${conversationId}/mode`, payload: { chatMode: 'roleplay' } })
  expect(denied.statusCode).toBe(401)
  await sql('UPDATE world_actors SET location_id = $1 WHERE id = ANY($2::text[])', [home.id, [self.id, other, companionId]])
  const samePlaceEvents = Number((await sql("SELECT count(*) AS n FROM world_events WHERE world_id = $1 AND kind = 'move'", [worldId]))[0].n)
  await api('PATCH', `/ai/conversations/${conversationId}/mode`, { chatMode: 'roleplay' })
  expect(Number((await sql("SELECT count(*) AS n FROM world_events WHERE world_id = $1 AND kind = 'move'", [worldId]))[0].n)).toBe(samePlaceEvents)
  expect((await api<{ sessions: Array<{ conversationId: string; chatMode: string }> }>('GET', '/ai/sessions')).sessions.find((s) => s.conversationId === conversation.id)?.chatMode).toBe('roleplay')
  await api('PATCH', `/ai/conversations/${conversationId}/mode`, { chatMode: 'daily' })
  await sql('UPDATE world_actors SET location_id = $1 WHERE id = ANY($2::text[])', [home.id, [self.id, other]])
  await sql('UPDATE world_actors SET location_id = $1 WHERE id = $2', [destination.id, companionId])
  const beforeCalls = calls.length
  const beforeEvents = Number((await sql("SELECT count(*) AS n FROM world_events WHERE world_id = $1 AND kind = 'move'", [worldId]))[0].n)
  const results = await Promise.all([1, 2].map(() => api<{ sessions: Array<{ conversationId: string; chatMode: string }> }>('PATCH', `/ai/conversations/${conversationId}/mode`, { chatMode: 'roleplay' })))
  expect(results[0].sessions.find((s) => s.conversationId === conversation.id)?.chatMode).toBe('daily')
  const actors = await sql('SELECT id, location_id FROM world_actors WHERE id = ANY($1::text[])', [[self.id, other, companionId]])
  expect(actors.find((a) => a.id === self.id).location_id).toBe(destination.id)
  expect(actors.find((a) => a.id === other).location_id).toBe(home.id)
  expect(actors.find((a) => a.id === companionId).location_id).toBe(destination.id)
  expect(Number((await sql("SELECT count(*) AS n FROM world_events WHERE world_id = $1 AND kind = 'move'", [worldId]))[0].n)).toBe(beforeEvents + 1)
  expect(calls.length).toBe(beforeCalls)
  // Restore the original journey fixture.
  await sql('UPDATE world_actors SET location_id = $1 WHERE id = ANY($2::text[])', [home.id, [self.id, companionId]])
})

it('同一会话连走散步、到店点单、打烊拒绝和 AI 送回家，所在地点、在场人和账都一致', async () => {
  const initial = await map()
  const home = initial.locations.find((row) => row.kind === 'home')!
  const cafe = initial.businesses.find((row) => row.key === 'riverside_cafe')!
  const latte = cafe.products.find((row) => row.key === 'cafe_latte')!
  expect(typeof latte.stock).toBe('number')
  const homeScene = await scene()
  expect(homeScene).not.toHaveProperty('clock')
  expect(homeScene.locationName).toBe(home.name)
  expect(homeScene.people).toEqual(expect.arrayContaining([
    expect.objectContaining({ actorId: companionId, present: true, canMention: false }),
    expect.objectContaining({ actorId: baristaId, present: false, canMention: true }),
  ]))

  await turn(walk, 'journey-walk')
  const atCafe = await scene()
  expect(atCafe.locationName).toBe('河岸咖啡')
  expect(atCafe.people).toEqual(expect.arrayContaining([
    expect.objectContaining({ actorId: baristaId, name: '林夏', present: true, canMention: true }),
    expect.objectContaining({ actorId: companionId, present: true, canMention: false }),
  ]))
  expect(calls.some((row) => row.text === walk && row.tool?.includes('河岸咖啡'))).toBe(true)
  expect((await chat()).filter((row) => row.senderType === 'system' && row.content === '*你们一起到了河岸咖啡*')).toHaveLength(1)

  await turn(order, 'journey-order', baristaId)
  const callsAfterPurchase = calls.length
  await api('POST', '/ai/generations', { conversationId, content: order, clientNonce: 'journey-order' })
  expect(calls).toHaveLength(callsAfterPurchase)
  const purchased = await map()
  expect(purchased.wallet.balance).toBe(initial.wallet.balance - latte.price)
  expect(purchased.businesses.find((row) => row.id === cafe.id)?.products.find((row) => row.key === latte.key)?.stock)
    .toBe(latte.stock! - 1)
  expect((await chat()).filter((row) => row.senderType === 'system' && row.content.includes('在河岸咖啡买下拿铁×1'))).toHaveLength(1)
  const ledger = await api<{ transactions: Array<{ amount: number; memo: string }> }>('GET', `/world/${worldId}/transactions`)
  expect(ledger.transactions.filter((row) => row.amount === -latte.price && row.memo.includes('拿铁'))).toHaveLength(1)
  expect((await chat()).filter((row) => row.senderType === 'actor' && row.meta?.actor?.id === baristaId).at(-1)?.content)
    .toContain('**拿铁**')

  const [hours, minutes] = purchased.clock.hhmm.split(':').map(Number)
  const farInFuture = (hours! * 60 + minutes! + 180) % 1440
  await sql('UPDATE world_businesses SET open_minute = $1, close_minute = $2 WHERE id = $3',
    [farInFuture, (farInFuture + 1) % 1440, cafe.id])
  await turn(closedOrder, 'journey-closed', baristaId)
  expect(calls.some((row) => row.text === closedOrder && row.npc && /打烊|没营业|没开门|未营业|关门/.test(row.tool ?? ''))).toBe(true)
  const closed = await map()
  expect(closed.wallet.balance).toBe(purchased.wallet.balance)
  expect(closed.businesses.find((row) => row.id === cafe.id)?.products.find((row) => row.key === latte.key)?.stock)
    .toBe(latte.stock! - 1)
  expect((await chat()).some((row) => row.senderType === 'system' && /打烊|没营业|没开门|未营业|关门/.test(row.content))).toBe(true)

  await turn(goOn, 'journey-home')
  const returned = await scene()
  expect(returned.locationName).toBe(home.name)
  expect(returned.people).toEqual(expect.arrayContaining([
    expect.objectContaining({ actorId: companionId, present: true }),
    expect.objectContaining({ actorId: baristaId, present: false }),
  ]))
  const final = await map()
  expect(final.actors.find((row) => row.isSelf)?.locationId).toBe(home.id)
  expect(final.actors.find((row) => row.id === companionId)?.locationId).toBe(home.id)
  expect((await chat()).filter((row) => row.senderType === 'system' && row.content.includes('一起到了' + home.name)))
    .toHaveLength(1)
})

it('虚拟时钟随聊天场景返回，跳时后取新快照；现实时间不增加字段或副作用', async () => {
  const clockPath = `/world/${worldId}/clock`
  const before = await scene()
  expect(before).not.toHaveProperty('clock')
  await api('PATCH', clockPath, { mode: 'virtual', rate: 0 })
  const { clock } = await api<{ clock: WorldClockSnapshot }>('POST', clockPath + '/jump', { hhmm: '07:15' })
  const [ledgerBefore] = await sql('SELECT count(*) AS count FROM world_business_ledger WHERE world_id = $1', [worldId])
  const virtual = await scene()
  expect(virtual.clock).toMatchObject({
    mode: 'virtual', rate: 0, hhmm: '07:15', tz: clock.tz, dayKey: clock.dayKey, worldNow: clock.worldNow,
  })
  expect(virtual.clock!.serverNow).toBeGreaterThanOrEqual(clock.serverNow)
  expect(virtual.locationName).toBe(before.locationName)
  expect(virtual.people).toEqual(before.people)
  const [ledgerAfter] = await sql('SELECT count(*) AS count FROM world_business_ledger WHERE world_id = $1', [worldId])
  expect(ledgerAfter.count).toBe(ledgerBefore.count)
  await api('PATCH', clockPath, { mode: 'real' })
  expect(await scene()).not.toHaveProperty('clock')
})
