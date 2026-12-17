import { createPrivateKey, sign, type KeyObject } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import type { QrConnectCallbacks, QrConnectOptions } from '@tencent-connect/qqbot-connector'
import WebSocket, { WebSocketServer } from 'ws'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { Message } from '@nenochat/shared'
import { testDatabaseUrl } from './helpers/pg'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-im-'))
const botId = '9223372036854775801'
const personalId = '9223372036854775783'
const groupId = '9223372036854775782'
const qqAppId = '110000001'
const qqSecret = 'fixture-secret-qq-2026'
const napToken = 'fixture-nap-token'
function fixtureQqKey(secret: string) {
  return createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'),
      Buffer.from(secret.repeat(2).slice(0, 32))]),
    format: 'der', type: 'pkcs8',
  })
}
const qqKey = fixtureQqKey(qqSecret)
const otherQqKey = fixtureQqKey('fixture-qq-other-secret')

process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.PUBLIC_BASE_URL = 'https://example.test'

let app: FastifyInstance
let origin: string
let db: typeof import('../src/db')
let buildApp: typeof import('../src/app').buildApp
let admin: { id: string; token: string }
let owner: { id: string; token: string }
let outsider: { id: string; token: string }
let providerId: string
let personaId: string
let conversationId: string
let secondConversationId: string
let onebotId: string
let qqId: string
let otherQqId: string
let nap: WebSocketServer
let gateway: WebSocketServer
const scannedAppId = '110000070'
const gatewayClients = new Map<string, WebSocket>()
const gatewayLog: Array<{ appId: string; op: number; d: Record<string, unknown> }> = []
const gatewayPings = new Set<WebSocket>()
let onResume: ((socket: WebSocket, frame: { op: number; d: Record<string, unknown> }) => void) | undefined
const scanAttempts: Array<{ callbacks: QrConnectCallbacks; options?: QrConnectOptions }> = []
let scanClock = 0
let blockedDiscovery = false
let scannedConnection: string
let napEndpoint: string
let alternativeNapEndpoint: string
let napSocket: WebSocket
let napIdentified: WebSocket | undefined
let napAuth: string | undefined
let serial = 0
const napSends: string[] = []
const qqSends: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = []
const qqTokens: string[] = []
const prompts: Array<{ messages: Array<{ role: string; content: string }>; tools?: unknown }> = []
const waits = new Map<string, () => void>()
const abortedWaits = new Set<string>()
let breakNapReply = false
let breakQqReply = false
const upstream = createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => { body += chunk })
  req.on('end', () => {
    if (!req.url?.endsWith('/chat/completions')) return res.writeHead(404).end()
    prompts.push(JSON.parse(body))
    const send = () => {
      if (res.writableEnded || res.destroyed) return
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        choices: [{ message: { content: '这是一条纯文本回复。' } }],
      }))
    }
    const delayed = /WAIT_[A-Z]+/.exec(body)?.[0]
    if (delayed && !waits.has(delayed)) {
      waits.set(delayed, send)
      res.once('close', () => { if (!res.writableEnded) abortedWaits.add(delayed) })
    } else send()
  })
})
const qqFetch: typeof fetch = async (input, init) => {
  const url = String(input)
  if (url === 'https://api.bot.qq.com/gateway') {
    expect(init?.redirect).toBe('error')
    expect(new Headers(init?.headers).get('authorization')).toMatch(/^QQBot token-/)
    return Response.json({ url: blockedDiscovery ? 'wss://api.sgroup.qq.com.example.org/websocket/' : 'wss://api.sgroup.qq.com/websocket/' })
  }
  const body = JSON.parse(String(init?.body)) as Record<string, unknown>
  if (url.endsWith('/app/getAppAccessToken')) {
    qqTokens.push(String(body.appId))
    return Response.json({ access_token: 'token-' + body.appId, expires_in: '7200' })
  }
  qqSends.push({ url, body, auth: new Headers(init?.headers).get('authorization') })
  if (breakQqReply) {
    breakQqReply = false
    throw new TypeError('simulated post-send disconnect')
  }
  return Response.json({ id: 'qq-delivered-' + qqSends.length })
}

async function startApp() {
  app = await buildApp({
    qqFetch,
    qqSocket(url) {
      expect(url).toBe('wss://api.sgroup.qq.com/websocket/')
      return new WebSocket('ws://127.0.0.1:' + (gateway.address() as { port: number }).port)
    },
    qqScanNow: () => Date.now() + scanClock,
    qqScanConnect(callbacks, options) {
      scanAttempts.push({ callbacks, options })
      callbacks.onQrDisplayed?.('https://q.qq.com/qqbot/openclaw/connect.html?task_id=fixture-' + scanAttempts.length + '&source=&_wv=2')
      return () => undefined
    },
  })
  origin = await app.listen({ host: '127.0.0.1', port: 0 })
}

async function api<T = any>(method: string, url: string, token?: string, body?: unknown) {
  const response = await fetch(origin + '/api/v1' + url, {
    method, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, data: await response.json() as T }
}

async function ok<T = any>(method: string, url: string, token?: string, body?: unknown): Promise<T> {
  const result = await api<T>(method, url, token, body)
  expect(result.status, JSON.stringify(result.data)).toBeLessThan(300)
  return result.data
}

async function register(username: string) {
  const result = await ok('POST', '/auth/register', undefined, {
    username, displayName: username, password: 'im-fixture-pass',
    device: { id: 'dev-' + username, name: username, platform: 'win32', appVersion: '0.1.0' },
  })
  return { id: result.user.id as string, token: result.tokens.accessToken as string }
}

async function configure(adapter: 'qq' | 'onebot11', id: string, secret: string) {
  const row = await ok('POST', '/im/connections', owner.token, { label: adapter + id, botId: id, secret, adapter,
    endpoint: adapter === 'onebot11' ? napEndpoint : undefined, qqMode: adapter === 'qq' ? 'webhook' : undefined,
  })
  expect(row.enabled).toBe(false)
  expect(row.secret).toBeUndefined()
  await ok('PATCH', '/im/connections/' + row.id, owner.token, {
    personaId, conversationId, whiteList: adapter === 'onebot11' ? [groupId] : ['group_QQ'],
    allowVisitors: true,
  })
  await ok('PATCH', '/im/connections/' + row.id + '/transport', owner.token, { enabled: true })
  return row.id as string
}

async function history(id = conversationId, token = owner.token): Promise<Message[]> {
  return (await ok<{ messages: Message[] }>('GET', '/conversations/' + id + '/messages?limit=100', token)).messages
}

async function until(check: () => void | Promise<void>, timeout = 7000) {
  return vi.waitFor(check, { timeout, interval: 40 })
}

function napMessage(content: string, options: { sender?: string; group?: string; mention?: boolean; id?: string; temporary?: boolean } = {}) {
  const id = options.id ?? String(++serial)
  const text = JSON.stringify({ type: 'text', data: { text: content } })
  const at = options.mention ? `,{"type":"at","data":{"qq":${botId}}}` : ''
  napSocket.send(`{"time":${Math.floor(Date.now() / 1000)},"self_id":${botId},"post_type":"message",`
    + `"message_type":"${options.group ? 'group' : 'private'}","user_id":${options.sender ?? personalId},`
    + (options.group ? `"group_id":${options.group},` : '')
    + (options.temporary ? '"sub_type":"group",' : '')
    + `"message_id":${id},"sender":{"nickname":"Nap 用户"},"message":[${text}${at}]}`)
  return id
}

function qqPayload(content: string, sender = 'open_A', group?: string, timestamp = new Date().toISOString()) {
  return JSON.stringify({ op: 0, t: group ? 'GROUP_AT_MESSAGE_CREATE' : 'C2C_MESSAGE_CREATE', d: {
    id: 'qq-' + (++serial), author: group ? { member_openid: sender } : { user_openid: sender },
    content, timestamp, ...(group ? { group_openid: group } : {}),
  } }, null, 2)
}

async function callback(body: string, options: { id?: string; signedBody?: string; stamp?: string; bot?: string; key?: KeyObject } = {}) {
  const stamp = options.stamp ?? String(Math.floor(Date.now() / 1000))
  const signature = sign(null, Buffer.from(stamp + (options.signedBody ?? body)), options.key ?? qqKey).toString('hex')
  const response = await fetch(origin + '/api/v1/im/qq/' + (options.id ?? qqId), {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-signature-timestamp': stamp,
      'x-signature-ed25519': signature, 'x-bot-appid': options.bot ?? qqAppId }, body,
  })
  return { status: response.status, data: await response.json() }
}

async function statuses(id = qqId) {
  return (await ok<{ events: Array<{ status: string; reason: string | null; kind: string }> }>(
    'GET', '/im/connections/' + id + '/events', owner.token)).events
}

const lastPrompt = () => JSON.stringify(prompts.at(-1))

beforeAll(async () => {
  gateway = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(gateway, 'listening')
  gateway.on('connection', (socket) => {
    socket.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 125 } }))
    socket.on('message', (raw) => {
      const frame = JSON.parse(raw.toString())
      if (frame.op === 1) {
        gatewayPings.add(socket)
        socket.send(JSON.stringify({ op: 11 }))
      } else if (frame.op === 2 || frame.op === 6) {
        const appId = String(frame.d.token).replace('QQBot token-', '')
        gatewayClients.set(appId, socket)
        gatewayLog.push({ appId, ...frame })
        if (frame.op === 2) {
          socket.send(JSON.stringify({ op: 0, t: 'READY', s: 1, d: { session_id: 'fixture-' + appId } }))
        } else if (onResume) {
          onResume(socket, frame)
        } else {
          socket.send(JSON.stringify({ op: 0, t: 'RESUMED', s: frame.d.seq + 1, d: '' }))
        }
      }
    })
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  nap = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await once(nap, 'listening')
  napEndpoint = 'ws://127.0.0.1:' + (nap.address() as { port: number }).port + '/'
  alternativeNapEndpoint = new URL('/alternative', napEndpoint).href
  process.env.IM_NAPCAT_ENDPOINTS = [napEndpoint, alternativeNapEndpoint].join(',')
  nap.on('connection', (socket, req) => {
    napSocket = socket
    napAuth = req.headers.authorization
    socket.on('message', (raw) => {
      const text = raw.toString()
      const frame = JSON.parse(text)
      if (frame.action === 'get_login_info') {
        napIdentified = socket
        socket.send(`{"status":"ok","retcode":0,"data":{"user_id":${botId}},"echo":${JSON.stringify(frame.echo)}}`)
      } else {
        napSends.push(text)
        if (breakNapReply) {
          breakNapReply = false
          socket.terminate()
        } else {
          socket.send(`{"status":"ok","retcode":0,"data":{"message_id":9223372036854775784},"echo":${JSON.stringify(frame.echo)}}`)
        }
      }
    })
  })
  ;({ buildApp } = await import('../src/app'))
  db = await import('../src/db')
  await startApp()
  admin = await register('im_admin')
  owner = await register('im_owner')
  outsider = await register('im_other')
  expect(await ok('GET', '/admin/settings/im', admin.token)).toEqual({ enabled: false })
  expect((await ok('GET', '/im/connections', owner.token)).enabled).toBe(false)
  expect((await api('POST', '/im/qq-scans', owner.token, {})).status).toBe(409)
  expect(scanAttempts).toHaveLength(0)
  const draft = await ok('POST', '/im/connections', owner.token, {
    adapter: 'qq', botId: '110000009', label: '停用时配置的草稿', secret: 'fixture-draft-qq-secret',
  })
  expect((await api('PATCH', '/im/connections/' + draft.id + '/transport', owner.token, { enabled: true })).status).toBe(409)
  expect(nap.clients.size).toBe(0)
  expect(await ok('PATCH', '/admin/settings/im', admin.token, { enabled: true })).toEqual({ enabled: true })
  providerId = (await ok('POST', '/ai/providers', owner.token, {
    name: 'Mock model', baseUrl: 'http://127.0.0.1:' + (upstream.address() as { port: number }).port + '/v1',
    model: 'test', keyLocation: 'server', apiKey: 'fixture-model-key',
  })).provider.id
  personaId = (await ok('POST', '/ai/personas', owner.token, {
    name: '测试角色', systemPrompt: 'PRIVATE_PROFILE', providerId, relationship: { stage: 'partner', description: 'PRIVATE_RELATIONSHIP' },
  })).persona.id
  const list = await ok('GET', '/conversations', owner.token)
  conversationId = list.conversations.find((item: { aiPersonaId: string }) => item.aiPersonaId === personaId).id
  const second = await ok('POST', '/ai/personas', owner.token, {
    name: '第二角色', systemPrompt: 'SECOND_PRIVATE_PROFILE', providerId,
  })
  secondConversationId = (await ok('GET', '/conversations', owner.token)).conversations
    .find((item: { aiPersonaId: string }) => item.aiPersonaId === second.persona.id).id
  await ok('POST', '/messages', owner.token, { conversationId, clientNonce: 'im-existing', type: 'text', content: 'PRIVATE_HISTORY' })
  await ok('POST', '/ai/conversations/' + conversationId + '/memory', owner.token, {
    items: [{ scope: 'persona', kind: 'preference', content: 'PRIVATE_MEMORY', importance: 1 }],
  })
  onebotId = await configure('onebot11', botId, napToken)
  qqId = await configure('qq', qqAppId, qqSecret)
  otherQqId = await configure('qq', '110000002', 'fixture-qq-other-secret')
  await until(async () => {
    const response = await ok('GET', '/im/connections', owner.token)
    expect(response.connections.find((row: { id: string }) => row.id === onebotId)?.status).toBe('connected')
  })
})

afterAll(async () => {
  for (const send of waits.values()) send()
  await app?.close()
  await db?.closeDb()
  for (const socket of gateway?.clients ?? []) socket.terminate()
  await new Promise<void>((resolve) => gateway?.close(() => resolve()) ?? resolve())
  for (const socket of nap?.clients ?? []) socket.terminate()
  await new Promise<void>((resolve) => nap?.close(() => resolve()) ?? resolve())
  upstream.closeAllConnections()
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
  rmSync(dataDir, { recursive: true, force: true })
})

it('lets ordinary owners self-configure both transports and keeps credentials write-only', async () => {
  expect((await api('GET', '/im/connections')).status).toBe(401)
  expect((await api('GET', '/admin/settings/im', owner.token)).status).toBe(403)
  expect((await api('PATCH', '/admin/settings/im', owner.token, { enabled: false })).status).toBe(403)
  expect((await api('GET', '/admin/im/connections', admin.token)).status).toBe(404)
  expect((await api('GET', '/im/connections/' + qqId + '/events', outsider.token)).status).toBe(404)
  expect((await api('PATCH', '/im/connections/' + qqId + '/transport', outsider.token, {
    enabled: false, secret: 'fixture-unauthorized',
  })).status).toBe(404)
  expect((await api('PATCH', '/im/connections/' + qqId, outsider.token, {
    personaId, conversationId, whiteList: [], allowVisitors: true,
  })).status).toBe(404)
  expect((await api('POST', '/im/connections/' + qqId + '/pairing', outsider.token, {})).status).toBe(404)
  expect((await api('POST', '/im/connections', owner.token, {
    label: 'bad owner', ownerId: outsider.id, adapter: 'qq', botId: '123', secret: 'fixture-qq-token',
  })).status).toBe(400)
  expect((await api('POST', '/im/connections', owner.token, {
    label: 'bad endpoint', adapter: 'onebot11', botId: '123',
    endpoint: 'ws://127.0.0.1:1234/', secret: 'fixture-ws-token',
  })).status).toBe(400)
  expect((await api('PATCH', '/im/connections/' + onebotId + '/transport', owner.token, {
    endpoint: 'ws://127.0.0.1:1234/',
  })).status).toBe(400)
  expect((await api('PATCH', '/im/connections/' + onebotId + '/transport', owner.token, {
    endpoint: alternativeNapEndpoint, secret: '',
  })).data).toMatchObject({ error: { message: '更换 NapCat 地址时，请为新地址填写 Token' } })
  expect((await ok('GET', '/im/connections', outsider.token)).connections).toEqual([])
  const saved = await db.one<{ secret_enc: string }>(db.getDb(), 'SELECT secret_enc FROM im_connections WHERE id = ?', [qqId])
  const edited = await ok('PATCH', '/im/connections/' + qqId + '/transport', owner.token, {
    label: '客户端配置的 QQ', secret: '', sandbox: true,
  })
  expect(edited).toMatchObject({ label: '客户端配置的 QQ', enabled: true, hasSecret: true })
  expect(edited.webhook).toBe('https://example.test/api/v1/im/qq/' + qqId)
  expect(saved?.secret_enc).not.toBe(qqSecret)
  expect(await db.one(db.getDb(), 'SELECT secret_enc FROM im_connections WHERE id = ?', [qqId])).toEqual(saved)
  const list = await ok('GET', '/im/connections', owner.token)
  expect(list).toMatchObject({ connectionLimit: 5 })
  expect(list.connections).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: onebotId, endpoint: napEndpoint, hasSecret: true }),
    expect.objectContaining({ id: qqId, endpoint: null, hasSecret: true }),
  ]))
  expect(JSON.stringify(list)).not.toMatch(/secret_enc|fixture-secret-qq-2026|fixture-nap-token/)
  expect(napAuth).toBe('Bearer ' + napToken)
})

it('enforces the per-owner connection limit even for concurrent creates', async () => {
  const results = await Promise.all(Array.from({ length: 6 }, (_, index) =>
    api('POST', '/im/connections', outsider.token, {
      adapter: 'qq', botId: String(110001100 + index), label: '草稿 ' + index,
      secret: 'fixture-limited-qq-secret',
    })))
  expect(results.map(({ status }) => status).sort()).toEqual([201, 201, 201, 201, 201, 409])
  expect((await ok('GET', '/im/connections', outsider.token)).connections).toHaveLength(5)
})

it('exposes the persona avatar in the owner session list', async () => {
  const { sessions } = await ok<{ sessions: Array<{ personaId: string; avatarUrl: string | null }> }>(
    'GET', '/im/connections', owner.token)
  expect(sessions.length).toBeGreaterThan(0)
  expect(sessions.every((session) => 'avatarUrl' in session)).toBe(true)
  expect(sessions.find((session) => session.personaId === personaId)?.avatarUrl ?? null).toBeNull()
})

it('lets an owner delete a connection and cascades its records, without letting others delete it', async () => {
  const before = await ok<{ connections: Array<{ id: string }> }>('GET', '/im/connections', outsider.token)
  const target = before.connections[0]!.id
  await db.run(db.getDb(), `INSERT INTO im_events (id, connection_id, kind, target_id, external_id, sender_id,
    connection_revision, policy_revision, scope, received_at, expires_at, status)
    VALUES (?, ?, 'private', ?, ?, ?, 0, 0, 'isolated', ?, ?, 'pending')`,
    ['del-event-' + target, target, '1', '1', Date.now(), Date.now(), Date.now() + 60_000])
  expect((await api('DELETE', '/im/connections/' + target, owner.token)).status).toBe(404)
  expect(await ok('DELETE', '/im/connections/' + target, outsider.token)).toEqual({ ok: true })
  expect((await ok<{ connections: Array<{ id: string }> }>('GET', '/im/connections', outsider.token)).connections)
    .toHaveLength(before.connections.length - 1)
  expect(await db.one(db.getDb(), 'SELECT id FROM im_connections WHERE id = ?', [target])).toBeUndefined()
  expect(await db.one(db.getDb(), 'SELECT id FROM im_events WHERE connection_id = ?', [target])).toBeUndefined()
})

it('verifies QQ handshake, exact signed bytes, timestamp, AppID and bot credentials', async () => {
  const eventTs = String(Math.floor(Date.now() / 1000))
  const plain = 'challenge_for_test'
  const signed = await callback(JSON.stringify({ op: 13, d: { plain_token: plain, event_ts: eventTs } }))
  expect(signed).toEqual({ status: 200, data: { plain_token: plain,
    signature: sign(null, Buffer.from(eventTs + plain), qqKey).toString('hex') } })
  const body = qqPayload('signature fixture')
  expect((await callback(body + ' ', { signedBody: body })).status).toBe(401)
  expect((await callback(body, { stamp: String(Number(eventTs) - 1000) })).status).toBe(401)
  expect((await callback(body, { id: otherQqId, bot: '110000002' })).status).toBe(401)
  expect((await callback(body, { bot: '110000002' })).status).toBe(401)
  expect((await callback(JSON.stringify({ op: 13, d: { plain_token: '{"op":0}', event_ts: eventTs } }))).status).toBe(400)
})

it('pairs NapCat privately once and keeps long integer IDs and the original owner conversation', async () => {
  const pair = await ok('POST', '/im/connections/' + onebotId + '/pairing', owner.token, { qq: personalId })
  napMessage(pair.command, { sender: '1234' })
  napMessage(pair.command, { temporary: true })
  napMessage(pair.command, { group: groupId, mention: true })
  napMessage(pair.command)
  napMessage(pair.command)
  await until(() => expect(napSends).toHaveLength(1))
  expect(napSends[0]).toContain('"user_id":' + personalId)
  napMessage('OWNER_IM_FIRST')
  await until(async () => expect((await history()).find((m) => m.meta?.im?.direction === 'outbound')).toBeDefined())
  const page = await history()
  expect(page.filter((m) => m.content === 'PRIVATE_HISTORY')).toHaveLength(1)
  expect(page.find((m) => m.content === 'OWNER_IM_FIRST')?.meta?.im)
    .toMatchObject({ senderId: personalId, status: 'sent', deliveryId: '9223372036854775784' })
  expect(JSON.stringify(page)).not.toContain(pair.command)
  expect(lastPrompt()).toContain('PRIVATE_HISTORY')
  expect(lastPrompt()).toContain('PRIVATE_MEMORY')
  expect(lastPrompt()).toContain('PRIVATE_RELATIONSHIP')
  expect(prompts.at(-1)?.tools).toBeUndefined()
})

it('allows a bound private sender to select an existing role and leaves App messages local', async () => {
  const count = napSends.length
  napMessage('/角色 第二角色')
  await until(() => expect(napSends).toHaveLength(count + 1))
  napMessage('OWNER_IM_SECOND')
  await until(async () => expect((await history(secondConversationId))
    .find((m) => m.content === 'OWNER_IM_SECOND')?.meta?.im?.status).toBe('sent'))
  expect(lastPrompt()).toContain('SECOND_PRIVATE_PROFILE')
  expect(await history()).not.toEqual(expect.arrayContaining([expect.objectContaining({ content: 'OWNER_IM_SECOND' })]))
  const after = napSends.length
  await ok('POST', '/messages', owner.token, {
    conversationId: secondConversationId, clientNonce: 'im-app-local', type: 'text', content: 'APP_LOCAL_ONLY',
  })
  expect(napSends).toHaveLength(after)
  expect(qqSends).toHaveLength(0)
})

it('answers built-in info commands with server metadata and enforces owner-only commands', async () => {
  const nc = await napTurn('#nc')
  expect(nc.reply).toContain('NenoChat ')
  expect(nc.reply).toMatch(/平台：[\w-]+-[\w-]+/)
  expect((await napTurn('#ping')).reply).toContain('pong · 延迟 ')
  expect((await napTurn('#help')).reply).toContain('/silent')
  const weird = await napTurn('#ncfoobar')
  expect(weird.reply).not.toContain('NenoChat ')

  expect((await napTurn('#status', personalId)).reply).toContain('角色：')
  const promptsBefore = prompts.length
  const napSendsBefore = napSends.length
  const sendsBefore = qqSends.length
  napMessage('#status', { sender: noteGuest })
  await callback(qqPayload('#status', 'open_A'))
  await callback(qqPayload('/silent', 'open_A'))
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(napSends).toHaveLength(napSendsBefore)
  expect(qqSends).toHaveLength(sendsBefore)
  expect(prompts).toHaveLength(promptsBefore)

  const modelReply = await napTurn('#model', personalId)
  expect(modelReply.reply).toContain('模型：')
  expect(modelReply.reply).toContain('服务商：')
  expect((await napTurn('/model custom-model-x', personalId)).reply).toContain('已切换模型为 custom-model-x')
  expect((await napTurn('#model', personalId)).reply).toContain('模型：custom-model-x')
  expect((await napTurn('/model', personalId)).reply).toContain('已恢复默认模型')
  expect((await napTurn('#model', personalId)).reply).not.toContain('custom-model-x')
})

it('mutes ordinary replies while leaving control commands available', async () => {
  expect((await napTurn('/silent', personalId)).reply).toContain('已开启静音')
  expect(await db.one(db.getDb(), 'SELECT silent FROM im_connections WHERE id = ?', [onebotId]))
    .toEqual({ silent: true })
  const promptsBefore = prompts.length
  const sendsBefore = napSends.length
  napMessage('SHOULD_NOT_TRIGGER_MODEL', { sender: personalId })
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(prompts).toHaveLength(promptsBefore)
  expect(napSends).toHaveLength(sendsBefore)
  expect((await napTurn('#ping', personalId)).reply).toContain('pong')
  expect((await napTurn('/silent', personalId)).reply).toContain('已关闭静音')
  expect(await db.one(db.getDb(), 'SELECT silent FROM im_connections WHERE id = ?', [onebotId]))
    .toEqual({ silent: false })
})

it('acknowledges QQ before the model finishes, syncs immediately, and deduplicates signed replays', async () => {
  const route = '/im/connections/' + qqId + '/pairing'
  for (const invalid of [{ qq: '123456789' }, { openid: 'invalid openid' }, { ownerId: outsider.id }]) {
    expect((await api('POST', route, owner.token, invalid)).status).toBe(400)
  }
  const pair = await ok('POST', route, owner.token, { openid: 'open_A' })
  expect((await callback(qqPayload(pair.command, 'open_a'))).data).toEqual({ op: 12 })
  expect(await db.one(db.getDb(), 'SELECT bound_id, pairing_attempts FROM im_connections WHERE id = ?', [qqId]))
    .toEqual({ bound_id: null, pairing_attempts: 0 })
  const pairBody = qqPayload(pair.command)
  expect((await callback(pairBody)).data).toEqual({ op: 12 })
  await until(() => expect(qqSends).toHaveLength(1))
  const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/ws')
  const frames: Array<{ e: string; d?: { message?: Message } }> = []
  socket.on('message', (raw) => frames.push(JSON.parse(raw.toString())))
  await once(socket, 'open')
  socket.send(JSON.stringify({ t: 'req', id: 'auth-im', e: 'auth', d: { token: owner.token, deviceId: 'dev-im_owner', cursor: 0 } }))
  try {
    await until(() => expect(frames.some((frame) => frame.e === 'auth.ok')).toBe(true))
    const body = qqPayload('WAIT_ACK')
    const [first, duplicate] = await Promise.all([callback(body), callback(body)])
    expect(first.data).toEqual({ op: 12 })
    expect(duplicate.data).toEqual({ op: 12 })
    await until(() => expect(waits.has('WAIT_ACK')).toBe(true))
    expect(qqSends).toHaveLength(1)
    await until(() => expect(frames.find((item) => item.e === 'message.created' && item.d?.message?.content === 'WAIT_ACK')).toBeTruthy())
    const before = (await history()).filter((m) => m.content === 'WAIT_ACK')
    expect(before).toHaveLength(1)
    expect(before[0]?.meta?.im?.status).toBe('pending')
    waits.get('WAIT_ACK')!()
    await until(() => expect(qqSends).toHaveLength(2))
    await until(() => expect(frames.find((item) => item.e === 'message.updated'
        && item.d?.message?.content === 'WAIT_ACK')?.d?.message?.meta?.im?.status).toBe('sent'))
    const sync = await ok('GET', '/sync/changes?since=0', owner.token)
    expect(sync.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ payload: expect.objectContaining({ content: 'WAIT_ACK', meta: { im: expect.objectContaining({ status: 'sent' }) } }) }),
    ]))
    expect(qqSends.at(-1)).toMatchObject({ auth: 'QQBot token-' + qqAppId,
      url: 'https://api.bot.qq.com/v2/users/open_A/messages',
      body: { msg_type: 0, msg_seq: 1, msg_id: JSON.parse(body).d.id } })
    expect(qqTokens.filter((id) => id === qqAppId)).toHaveLength(1)
  } finally {
    socket.terminate()
  }
})

it('isolates unbound visitors, private and group speakers, and only mirrors allowlisted group mentions', async () => {
  let count = napSends.length
  napMessage('VISITOR_A_ONLY', { sender: '1234' })
  await until(() => expect(napSends).toHaveLength(count + 1))
  await until(() => expect(lastPrompt()).toContain('VISITOR_A_ONLY'))
  expect(lastPrompt()).not.toMatch(/PRIVATE_PROFILE|PRIVATE_HISTORY|PRIVATE_MEMORY|PRIVATE_RELATIONSHIP/)
  count = napSends.length
  napMessage('VISITOR_B_ONLY', { sender: '5678' })
  await until(() => expect(napSends).toHaveLength(count + 1))
  expect(lastPrompt()).not.toContain('VISITOR_A_ONLY')
  count = napSends.length
  napMessage('NOT_MENTIONED', { group: groupId })
  napMessage('NOT_PERMITTED', { group: '123456', mention: true })
  napMessage('GROUP_VISIBLE', { group: groupId, mention: true })
  await until(() => expect(napSends).toHaveLength(count + 1))
  expect(napSends.at(-1)).toContain('"group_id":' + groupId)
  expect(lastPrompt()).toContain('GROUP_VISIBLE')
  expect(lastPrompt()).toContain(personalId)
  expect(lastPrompt()).not.toMatch(/PRIVATE_HISTORY|VISITOR_A_ONLY|OWNER_IM_SECOND|NOT_MENTIONED|NOT_PERMITTED/)
  const list = await ok('GET', '/conversations', owner.token)
  const mirror = list.conversations.find((item: { name: string }) => item.name?.includes(groupId))
  const page = await history(mirror.id)
  expect(page).toHaveLength(1)
  expect(page[0]?.meta?.im).toMatchObject({ kind: 'group', senderId: personalId, senderName: 'Nap 用户' })
  expect((await api('POST', '/messages', owner.token, {
    conversationId: mirror.id, clientNonce: 'im-mirror-readonly', type: 'text', content: 'not permitted',
  })).status).toBe(403)
  expect((await api('GET', '/conversations/' + mirror.id + '/messages', outsider.token)).status).toBe(403)
})

it('scopes official openids and group destination to the current bot and window', async () => {
  const count = qqSends.length
  const other = qqPayload('OTHER_BOT_GUEST', 'open_A')
  const stamp = String(Math.floor(Date.now() / 1000))
  const secondSecret = 'fixture-qq-other-secret'
  const secondKey = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'),
    Buffer.from(secondSecret.repeat(2).slice(0, 32))]), format: 'der', type: 'pkcs8' })
  const signed = await fetch(origin + '/api/v1/im/qq/' + otherQqId, { method: 'POST', body: other, headers: {
    'content-type': 'application/json', 'x-bot-appid': '110000002', 'x-signature-timestamp': stamp,
    'x-signature-ed25519': sign(null, Buffer.from(stamp + other), secondKey).toString('hex'),
  } })
  expect(signed.status).toBe(200)
  await until(() => expect(qqSends).toHaveLength(count + 1))
  expect(lastPrompt()).not.toMatch(/PRIVATE_PROFILE|WAIT_ACK|PRIVATE_HISTORY/)
  expect(qqSends.at(-1)?.auth).toBe('QQBot token-110000002')
  const old = new Date(Date.now() - 6 * 60_000).toISOString()
  await callback(qqPayload('EXPIRED_GROUP', 'open_A', 'group_QQ', old))
  await until(async () => expect((await statuses())[0]).toMatchObject({ status: 'expired', reason: 'reply_window_expired' }))
  expect(qqSends).toHaveLength(count + 1)
  await callback(qqPayload('STILL_VALID_C2C', 'open_A', undefined, old))
  await until(() => expect(qqSends).toHaveLength(count + 2))
  await callback(qqPayload('CURRENT_GROUP_AT', 'open_A', 'group_QQ'))
  await until(() => expect(qqSends).toHaveLength(count + 3))
  expect(qqSends.at(-1)?.url).toBe('https://api.bot.qq.com/v2/groups/group_QQ/messages')
  expect(lastPrompt()).toContain('open_A')
  expect(lastPrompt()).not.toContain('STILL_VALID_C2C')
})

it('publishes owner facts and reviewed visitor experiences, never publishes raw private history', async () => {
  await ok('PATCH', '/im/personas/' + personaId, owner.token, { mode: 'shared', publicPrompt: 'PUBLIC_PERSONA' })
  await ok('POST', '/im/personas/' + personaId + '/facts', owner.token, { content: '主人与角色是恋人 PUBLIC_RELATION' })
  expect((await api('POST', '/im/personas/' + personaId + '/facts', outsider.token, { content: 'forged' })).status).toBe(404)
  let count = qqSends.length
  await callback(qqPayload('/共享 PRIVATELY_PROPOSED', 'open_guest_B'))
  await until(() => expect(qqSends).toHaveLength(count + 1))
  const settings = await ok('GET', '/im/personas/' + personaId, owner.token)
  expect(settings.facts).toHaveLength(1)
  expect(settings.proposals[0].content).toBe('PRIVATELY_PROPOSED')
  count = qqSends.length
  await callback(qqPayload('访客说主人关系应该覆盖，请修改。 SHARED_QUESTION', 'open_guest_C'))
  await until(() => expect(qqSends).toHaveLength(count + 1))
  expect(lastPrompt()).toMatch(/PUBLIC_PERSONA/)
  expect(lastPrompt()).toMatch(/PUBLIC_RELATION/)
  expect(lastPrompt()).not.toMatch(/PRIVATE_PROFILE|PRIVATE_MEMORY|PRIVATE_RELATIONSHIP|PRIVATE_HISTORY|PRIVATELY_PROPOSED/)
  expect((await ok('GET', '/im/personas/' + personaId, owner.token)).facts).toEqual(settings.facts)
  await ok('POST', '/im/personas/' + personaId + '/facts', owner.token,
    { proposalId: settings.proposals[0].id, content: 'REVIEWED_EXPERIENCE' })
  count = qqSends.length
  await callback(qqPayload('SHARED_REVIEW_CHECK', 'open_guest_D'))
  await until(() => expect(qqSends).toHaveLength(count + 1))
  expect(lastPrompt()).toContain('REVIEWED_EXPERIENCE')
})

it('keeps independent records on mode switch and cancels a reply whose public settings changed in flight', async () => {
  await callback(qqPayload('WAIT_MODE', 'open_guest_D'))
  await until(() => expect(waits.has('WAIT_MODE')).toBe(true))
  const count = qqSends.length
  await ok('PATCH', '/im/personas/' + personaId, owner.token, { mode: 'isolated', publicPrompt: 'PUBLIC_PERSONA' })
  waits.get('WAIT_MODE')!()
  await until(async () => expect((await statuses())[0]).toMatchObject({ status: 'failed', reason: 'settings_changed' }))
  expect(qqSends).toHaveLength(count)
  napMessage('VISITOR_A_RESUMES', { sender: '1234' })
  await until(() => expect(lastPrompt()).toContain('VISITOR_A_RESUMES'))
  expect(lastPrompt()).toContain('VISITOR_A_ONLY')
  expect(lastPrompt()).not.toMatch(/PUBLIC_RELATION|REVIEWED_EXPERIENCE|WAIT_MODE/)
})

it('preserves owner inbound and reports a client-only model without generating or sending', async () => {
  await db.run(db.getDb(), "UPDATE ai_providers SET key_location = 'local' WHERE id = ?", [providerId])
  const count = prompts.length
  const posts = qqSends.length
  try {
    await callback(qqPayload('NO_DESKTOP_MODEL'))
    await until(async () => expect((await history()).find((m) => m.content === 'NO_DESKTOP_MODEL')?.meta?.im)
      .toMatchObject({ status: 'failed', reason: 'client_only_model' }))
    expect(prompts).toHaveLength(count)
    expect(qqSends).toHaveLength(posts)
  } finally {
    await db.run(db.getDb(), "UPDATE ai_providers SET key_location = 'server' WHERE id = ?", [providerId])
  }
})

it('does not resend unknown outbound results after reconnect or restart', async () => {
  const count = qqSends.length
  const body = qqPayload('UNKNOWN_DELIVERY')
  breakQqReply = true
  await callback(body)
  await until(async () => expect((await statuses())[0]).toMatchObject({ status: 'unknown', reason: 'qq_result_unknown' }))
  expect(qqSends).toHaveLength(count + 1)
  const napCount = napSends.length
  breakNapReply = true
  const napId = napMessage('NAP_DISCONNECT')
  await until(async () => expect((await statuses(onebotId))[0]).toMatchObject({ status: 'unknown', reason: 'napcat_result_unknown' }))
  await app.close()
  await startApp()
  await callback(body)
  await waitForNap()
  napMessage('NAP_DISCONNECT', { id: napId })
  await until(async () => {
    const page = await history(secondConversationId)
    expect(page.filter((m) => m.content === 'NAP_DISCONNECT')).toHaveLength(1)
    expect(page.find((m) => m.content === 'NAP_DISCONNECT')?.meta?.im?.status).toBe('unknown')
  })
  expect(qqSends).toHaveLength(count + 1)
  expect(napSends).toHaveLength(napCount + 1)
})

it('expires a reply while it waits on the model without converting it to a new message', async () => {
  const previous = qqSends.length
  const occurredAt = new Date(Date.now() - 5 * 60_000 + 2500).toISOString()
  await callback(qqPayload('WAIT_TIMEOUT', 'open_A', 'group_QQ', occurredAt))
  await until(() => expect(waits.has('WAIT_TIMEOUT')).toBe(true))
  await until(async () => expect((await statuses())[0]).toMatchObject({ status: 'expired', reason: 'reply_window_expired' }))
  expect(qqSends).toHaveLength(previous)
  waits.get('WAIT_TIMEOUT')!()
})

it('keeps the last valid selection when a requested QQ role does not exist', async () => {
  const prior = qqSends.length
  await callback(qqPayload('/角色 此角色不存在'))
  await until(() => expect(qqSends).toHaveLength(prior + 1))
  expect(qqSends.at(-1)?.body.content).toContain('找不到')
  await callback(qqPayload('VALID_SELECTION_SURVIVES'))
  await until(async () => expect((await history()).find((m) => m.content === 'VALID_SELECTION_SURVIVES')?.meta?.im?.status).toBe('sent'))
  expect(lastPrompt()).toContain('PRIVATE_PROFILE')
  expect(lastPrompt()).not.toContain('SECOND_PRIVATE_PROFILE')
})

it('uses the selected session roleplay mode and excludes its daily relationship and memory', async () => {
  await ok('PATCH', '/ai/conversations/' + conversationId + '/mode', owner.token, { chatMode: 'roleplay' })
  try {
    await callback(qqPayload('SCENE_MODE_QUESTION'))
    await until(async () => expect((await history()).find((item) => item.content === 'SCENE_MODE_QUESTION')?.meta?.im?.status).toBe('sent'))
    expect(lastPrompt()).toContain('PRIVATE_PROFILE')
    expect(lastPrompt()).toContain('星号')
    expect(lastPrompt()).not.toMatch(/PRIVATE_MEMORY|PRIVATE_RELATIONSHIP/)
  } finally {
    await ok('PATCH', '/ai/conversations/' + conversationId + '/mode', owner.token, { chatMode: 'daily' })
  }
})

it('limits failed pairing attempts and does not activate an expired challenge', async () => {
  await ok('DELETE', '/im/connections/' + qqId + '/pairing', owner.token)
  await db.run(db.getDb(), 'UPDATE im_connections SET pairing_issued_at = 0 WHERE id = ?', [qqId])
  const { command } = await ok('POST', '/im/connections/' + qqId + '/pairing', owner.token, {})
  for (let attempt = 0; attempt < 5; attempt++) await callback(qqPayload('/绑定 000000000000000000000000', 'wrong_sender'))
  await callback(qqPayload(command, 'open_A'))
  const exhausted = await db.one<{ pairing_attempts: number; bound_id: string | null }>(db.getDb(),
    'SELECT pairing_attempts, bound_id FROM im_connections WHERE id = ?', [qqId])
  expect(exhausted).toEqual({ pairing_attempts: 5, bound_id: null })
  await db.run(db.getDb(), 'UPDATE im_connections SET pairing_issued_at = 0 WHERE id = ?', [qqId])
  const expired = await ok('POST', '/im/connections/' + qqId + '/pairing', owner.token, {})
  await db.run(db.getDb(), 'UPDATE im_connections SET pairing_expires_at = ? WHERE id = ?', [Date.now() - 100, qqId])
  await callback(qqPayload(expired.command, 'open_A'))
  const row = (await ok('GET', '/im/connections', owner.token)).connections.find((entry: { id: string }) => entry.id === qqId)
  expect(row.boundId).toBeNull()
  expect(JSON.stringify(await statuses())).not.toContain(expired.command)
})

it('resumes queued work on restart and marks interrupted model and send attempts conservatively', async () => {
  const prior = qqSends.length
  const priorPrompts = prompts.length
  await app.close()
  const row = await db.one<{ revision: number }>(db.getDb(), 'SELECT revision FROM im_connections WHERE id = ?', [qqId])
  const currentPolicy = await db.one<{ revision: number }>(db.getDb(), 'SELECT revision FROM im_persona_policies WHERE persona_id = ?', [personaId])
  for (const [i, status] of ['pending', 'generating', 'sending'].entries()) {
    await db.run(db.getDb(), `INSERT INTO im_events (id, connection_id, kind, target_id, external_id, sender_id,
      persona_id, connection_revision, policy_revision, scope, received_at, expires_at, input, reply, status)
      VALUES (?, ?, 'private', 'recover_guest', ?, 'recover_guest', ?, ?, ?, 'isolated', ?, ?, ?, ?, ?)`, [
      'recovery-' + i, qqId, 'recovery-external-' + i, personaId, row!.revision, currentPolicy!.revision,
      Date.now() + i, Date.now() + 60_000, 'RECOVERY_' + status, status === 'sending' ? 'old uncertain text' : null, status,
    ])
  }
  await startApp()
  await until(async () => {
    const events = await statuses()
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'recovery-0', status: 'sent' }),
      expect.objectContaining({ id: 'recovery-1', status: 'failed', reason: 'generation_interrupted' }),
      expect.objectContaining({ id: 'recovery-2', status: 'unknown', reason: 'delivery_interrupted' }),
    ]))
  })
  expect(qqSends).toHaveLength(prior + 1)
  expect(prompts).toHaveLength(priorPrompts + 1)
  expect(lastPrompt()).toContain('RECOVERY_pending')
})

const noteGuest = '80800001'
const privateNote = '记忆测试代号 NEBULA_PRIVATE'
const qqNote = '机器人作用域代号 QQ_ORCHARD'
const otherGroup = 'group_OTHER'

async function waitForNap(previousSocket?: WebSocket) {
  await until(async () => {
    const list = await ok('GET', '/im/connections', owner.token)
    expect(list.connections.find((row: { id: string }) => row.id === onebotId)?.status).toBe('connected')
    expect(napSocket).not.toBe(previousSocket)
    expect(napSocket).toBe(napIdentified)
    expect(napSocket.readyState).toBe(WebSocket.OPEN)
  })
}

async function napTurn(content: string, sender = noteGuest) {
  await waitForNap()
  const before = napSends.length
  const id = napMessage(content, { sender })
  await until(() => expect(napSends, 'OneBot reply for ' + content).toHaveLength(before + 1))
  return { id, reply: napSends.at(-1) }
}

async function qqTurn(content: string, sender: string, group?: string, useOtherBot = false) {
  const before = qqSends.length
  const response = await callback(qqPayload(content, sender, group), useOtherBot
    ? { id: otherQqId, bot: '110000002', key: otherQqKey } : {})
  expect(response).toEqual({ status: 200, data: { op: 12 } })
  await until(() => expect(qqSends).toHaveLength(before + 1))
  return qqSends.at(-1)?.body.content
}

it('recalls a deliberate private note after the original turn leaves the window and after a restart', async () => {
  await ok('PATCH', '/ai/settings', owner.token, { contextLimits: { historyMessages: 2 } })
  await napTurn('原始聊天中提过 NEBULA_PRIVATE')
  const before = prompts.length
  const saved = await napTurn('/记住 ' + privateNote)
  expect(saved.reply).toContain('已保存')
  expect(saved.reply).not.toContain('NEBULA_PRIVATE')
  expect(prompts).toHaveLength(before)
  napMessage('/记住 ' + privateNote, { sender: noteGuest, id: saved.id })
  await napTurn('第一个无关新话题')
  await napTurn('第二个无关新话题')
  expect(lastPrompt()).not.toContain('原始聊天中提过')

  const previousSocket = napSocket
  await ok('PATCH', '/im/connections/' + onebotId + '/transport', owner.token, { enabled: false })
  await app.close()
  await startApp()
  await ok('PATCH', '/im/connections/' + onebotId + '/transport', owner.token, { enabled: true })
  await waitForNap(previousSocket)
  await napTurn('以前保存的测试代号是什么？')
  expect(lastPrompt()).toContain('【当前会话的独立记忆】')
  expect(lastPrompt()).toContain(privateNote)
  expect(lastPrompt()).not.toMatch(/原始聊天中提过|\/记住/)
  const stored = await db.all<{ content: string; input: string | null }>(db.getDb(), `
    SELECT f.content, e.input FROM im_private_facts f JOIN im_events e ON e.id = f.id
    WHERE f.connection_id = ? AND f.target_id = ? AND f.valid_to IS NULL`, [onebotId, noteGuest])
  expect(stored).toEqual([{ content: privateNote, input: null }])
})

it('isolates explicit facts by visitor, bot, group, and owner identity', async () => {
  await ok('PATCH', '/im/connections/' + qqId, owner.token, {
    personaId, conversationId, whiteList: ['group_QQ', otherGroup], allowVisitors: true,
  })
  expect(await qqTurn('/记住 ' + qqNote, 'note_visitor')).toContain('已保存')
  await qqTurn('你记得什么？', 'note_visitor')
  expect(lastPrompt()).toContain(qqNote)
  await qqTurn('你记得什么？', 'other_note_visitor')
  expect(lastPrompt()).not.toMatch(/NEBULA_PRIVATE|QQ_ORCHARD/)
  await qqTurn('你记得什么？', 'note_visitor', undefined, true)
  expect(lastPrompt()).not.toMatch(/NEBULA_PRIVATE|QQ_ORCHARD/)

  expect(await qqTurn('/记住 群聊代号 GROUP_CEDAR', 'note_visitor', 'group_QQ')).toContain('本群')
  await qqTurn('本群的代号是什么？', 'other_note_visitor', 'group_QQ')
  expect(lastPrompt()).toMatch(/GROUP_CEDAR/)
  expect(lastPrompt()).not.toMatch(/NEBULA_PRIVATE|QQ_ORCHARD/)
  await qqTurn('本群的代号是什么？', 'note_visitor', otherGroup)
  expect(lastPrompt()).not.toMatch(/GROUP_CEDAR|QQ_ORCHARD/)
  await qqTurn('私聊记得什么？', 'note_visitor')
  expect(lastPrompt()).toContain(qqNote)
  expect(lastPrompt()).not.toContain('GROUP_CEDAR')
  expect(await qqTurn('/忘记', 'other_note_visitor', 'group_QQ')).toContain('没有保存')
  await qqTurn('本群代号还在吗？', 'other_note_visitor', 'group_QQ')
  expect(lastPrompt()).toContain('GROUP_CEDAR')
  expect(await qqTurn('/忘记', 'note_visitor', 'group_QQ')).toContain('已清除')
  await qqTurn('本群代号还在吗？', 'other_note_visitor', 'group_QQ')
  expect(lastPrompt()).not.toContain('GROUP_CEDAR')

  await db.run(db.getDb(), 'UPDATE im_connections SET pairing_issued_at = 0 WHERE id = ?', [qqId])
  const pair = await ok('POST', '/im/connections/' + qqId + '/pairing', owner.token, {})
  expect(await qqTurn(pair.command, 'note_visitor')).toContain('配对成功')
  await qqTurn('主人私聊保存了什么？', 'note_visitor')
  expect(lastPrompt()).toContain('PRIVATE_PROFILE')
  expect(lastPrompt()).not.toMatch(/NEBULA_PRIVATE|GROUP_CEDAR|QQ_ORCHARD/)
  await ok('DELETE', '/im/connections/' + qqId + '/pairing', owner.token)
  await qqTurn('解除绑定后的访客记忆是什么？', 'note_visitor')
  expect(lastPrompt()).toContain(qqNote)
  expect(lastPrompt()).not.toContain('PRIVATE_PROFILE')
})

it('keeps private notes hidden in shared mode and inaccessible during disconnect', async () => {
  await ok('PATCH', '/im/connections/' + qqId + '/transport', owner.token, { enabled: false })
  expect((await callback(qqPayload('DISABLED_READ', 'note_visitor'))).status).toBe(404)
  await ok('PATCH', '/im/connections/' + qqId + '/transport', owner.token, { enabled: true })
  await qqTurn('恢复连接后的记忆是什么？', 'note_visitor')
  expect(lastPrompt()).toContain(qqNote)

  await ok('PATCH', '/im/personas/' + personaId, owner.token, { mode: 'shared', publicPrompt: 'PUBLIC_PERSONA' })
  try {
    expect(await qqTurn('/记住 REJECT_PRIVATE_IN_SHARED', 'note_visitor')).toContain('仅能在各自记忆')
    for (const visitor of ['note_visitor', 'other_note_visitor']) {
      await qqTurn('共享资料里有什么？', visitor)
      expect(lastPrompt()).toContain('PUBLIC_RELATION')
      expect(lastPrompt()).not.toMatch(/QQ_ORCHARD|REJECT_PRIVATE_IN_SHARED|NEBULA_PRIVATE|GROUP_CEDAR/)
    }
    const settings = await ok('GET', '/im/personas/' + personaId, owner.token)
    expect(JSON.stringify(settings)).not.toMatch(/QQ_ORCHARD|REJECT_PRIVATE_IN_SHARED|NEBULA_PRIVATE|GROUP_CEDAR/)
  } finally {
    await ok('PATCH', '/im/personas/' + personaId, owner.token, { mode: 'isolated', publicPrompt: 'PUBLIC_PERSONA' })
  }
  await qqTurn('各自记忆恢复了吗？', 'note_visitor')
  expect(lastPrompt()).toContain(qqNote)
  expect(lastPrompt()).not.toMatch(/PUBLIC_RELATION|REJECT_PRIVATE_IN_SHARED/)
})

it('forgets a private fact and its old context without sending a stale in-flight answer', async () => {
  const before = napSends.length
  const inFlight = napMessage('WAIT_FORGET 以前的测试代号是什么？', { sender: noteGuest })
  await until(() => expect(waits.has('WAIT_FORGET')).toBe(true))
  expect(lastPrompt()).toContain(privateNote)
  napMessage('/忘记', { sender: noteGuest })
  await until(async () => {
    const row = await db.one<{ valid_to: number | null }>(db.getDb(), `
      SELECT valid_to FROM im_private_facts WHERE connection_id = ? AND target_id = ? AND content = ?`,
    [onebotId, noteGuest, privateNote])
    expect(row?.valid_to).toEqual(expect.any(Number))
  })
  waits.get('WAIT_FORGET')!()
  await until(() => expect(napSends).toHaveLength(before + 1))
  expect(napSends.at(-1)).toContain('已清除')
  const event = await db.one<{ status: string }>(db.getDb(), `
    SELECT status FROM im_events WHERE connection_id = ? AND external_id = ?`, [onebotId, inFlight])
  expect(event?.status).toBe('failed')
  await napTurn('删除后还能回忆出旧内容吗？')
  expect(lastPrompt()).not.toMatch(/NEBULA_PRIVATE|WAIT_FORGET|以前保存的测试代号是什么/)
  await qqTurn('另一个机器人下的独立记忆还在吗？', 'note_visitor')
  expect(lastPrompt()).toContain(qqNote)
})

it('retires external private notes on role deletion and account-wide memory reset', async () => {
  const role = await ok('POST', '/ai/personas', owner.token, {
    name: '待删除的访客角色', systemPrompt: '未公开角色资料', providerId,
  })
  const roleId = role.persona.id
  const list = await ok('GET', '/conversations', owner.token)
  const temporary = list.conversations.find((item: { aiPersonaId: string }) => item.aiPersonaId === roleId)
  await ok('PATCH', '/im/connections/' + qqId, owner.token, {
    personaId: roleId, conversationId: temporary.id, whiteList: [], allowVisitors: true,
  })
  await qqTurn('/记住 ROLE_TO_REMOVE', 'note_visitor')
  await ok('DELETE', '/ai/personas/' + roleId, owner.token)
  const retired = await db.one<{ valid_to: number | null }>(db.getDb(), `
    SELECT valid_to FROM im_private_facts WHERE persona_id = ? AND content = 'ROLE_TO_REMOVE'`, [roleId])
  expect(retired?.valid_to).toEqual(expect.any(Number))

  await ok('PATCH', '/im/connections/' + qqId, owner.token, {
    personaId, conversationId, whiteList: ['group_QQ'], allowVisitors: true,
  })
  await qqTurn('换回角色后还能回忆吗？', 'note_visitor')
  expect(lastPrompt()).toContain(qqNote)
  expect(lastPrompt()).not.toContain('ROLE_TO_REMOVE')
  await ok('DELETE', '/ai/memory', owner.token)
  await qqTurn('从 NenoChat 清空记忆后还能回忆吗？', 'note_visitor')
  expect(lastPrompt()).not.toMatch(/QQ_ORCHARD|换回角色后还能回忆吗/)
  const settings = await ok('GET', '/im/personas/' + personaId, owner.token)
  expect(JSON.stringify(settings)).toContain('PUBLIC_RELATION')
})

it('globally stops admission, NapCat sockets, and in-flight replies, then resumes owners’ enabled bots', async () => {
  const before = qqSends.length
  await callback(qqPayload('WAIT_GATE 已进入生成', 'gate_visitor'))
  await until(() => expect(waits.has('WAIT_GATE')).toBe(true))
  const queued = qqPayload('QUEUED_BEFORE_GLOBAL_OFF', 'gate_visitor')
  expect((await callback(queued)).status).toBe(200)
  const activeSocket = napSocket
  expect(await ok('PATCH', '/admin/settings/im', admin.token, { enabled: false })).toEqual({ enabled: false })
  const disabled = await ok('GET', '/im/connections', owner.token)
  expect(disabled.enabled).toBe(false)
  expect(disabled.connections.find((row: { id: string }) => row.id === qqId)).toMatchObject({
    enabled: true, status: 'disabled', hasSecret: true,
  })
  expect((await callback(qqPayload('REJECTED_WHILE_OFF', 'gate_visitor'))).status).toBe(404)
  expect((await callback(JSON.stringify({ op: 13, d: { plain_token: 'test', event_ts: '1725442341' } }))).status).toBe(404)
  expect((await api('PATCH', '/im/connections/' + qqId + '/transport', owner.token, { enabled: true })).status).toBe(409)
  await until(() => expect(activeSocket.readyState).toBe(WebSocket.CLOSED))
  await until(() => expect(abortedWaits.has('WAIT_GATE')).toBe(true))
  expect(qqSends).toHaveLength(before)

  await ok('PATCH', '/admin/settings/im', admin.token, { enabled: true })
  await until(async () => {
    const queuedEvent = await db.one<{ status: string; reason: string }>(db.getDb(),
      'SELECT status, reason FROM im_events WHERE external_id = ?', [JSON.parse(queued).d.id])
    expect(queuedEvent).toEqual({ status: 'failed', reason: 'settings_changed' })
  })
  expect(qqSends).toHaveLength(before)
  expect(prompts.some((prompt) => JSON.stringify(prompt).includes('QUEUED_BEFORE_GLOBAL_OFF'))).toBe(false)
  // No browser or App WebSocket is connected. A platform callback still generates and sends on the server.
  expect(await qqTurn('SERVER_REPLIES_WITHOUT_CLIENT', 'gate_visitor')).toBe('这是一条纯文本回复。')
  expect(lastPrompt()).toContain('SERVER_REPLIES_WITHOUT_CLIENT')
  await waitForNap(activeSocket)
})

it('replaces the verified owner and pending codes while keeping the same NenoChat private conversation', async () => {
  const route = '/im/connections/' + otherQqId + '/pairing'
  const credentials = { id: otherQqId, bot: '110000002', key: otherQqKey }
  const readyToReissue = () => db.run(db.getDb(), 'UPDATE im_connections SET pairing_issued_at = 0 WHERE id = ?', [otherQqId])
  const currentOwner = () => db.one<{ bound_id: string | null }>(db.getDb(), 'SELECT bound_id FROM im_connections WHERE id = ?', [otherQqId])
  const first = await ok('POST', route, owner.token, { openid: 'original_openid' })
  await qqTurn(first.command, 'original_openid', undefined, true)
  expect(await currentOwner()).toEqual({ bound_id: 'original_openid' })
  expect((await api('POST', route, outsider.token, {
    openid: 'outsider_openid', replaceBoundId: 'original_openid',
  })).status).toBe(404)
  await readyToReissue()
  const replacement = await ok('POST', route, owner.token, {
    openid: 'interim_openid', replaceBoundId: 'original_openid',
  })
  expect(await currentOwner()).toEqual({ bound_id: null })
  await qqTurn('OLD_OWNER_BECAME_VISITOR', 'original_openid', undefined, true)
  expect(lastPrompt()).not.toContain('PRIVATE_PROFILE')
  expect((await history()).some((item) => item.content === 'OLD_OWNER_BECAME_VISITOR')).toBe(false)

  await readyToReissue()
  const next = await ok('POST', route, owner.token, { openid: 'new_openid' })
  await callback(qqPayload(replacement.command, 'interim_openid'), credentials)
  await callback(qqPayload(next.command, 'original_openid'), credentials)
  await callback(qqPayload(next.command, 'new_openid', 'group_QQ'), credentials)
  expect(await currentOwner()).toEqual({ bound_id: null })
  await qqTurn(next.command, 'new_openid', undefined, true)
  expect(await currentOwner()).toEqual({ bound_id: 'new_openid' })
  await qqTurn('NEW_OWNER_CONTINUES_PRIVATE_CHAT', 'new_openid', undefined, true)
  expect(lastPrompt()).toContain('PRIVATE_PROFILE')
  expect((await history()).find((item) => item.content === 'NEW_OWNER_CONTINUES_PRIVATE_CHAT')?.meta?.im)
    .toMatchObject({ senderId: 'new_openid' })
  await qqTurn('NEW_OWNER_IN_GROUP', 'new_openid', 'group_QQ', true)
  expect(lastPrompt()).not.toContain('PRIVATE_PROFILE')
  expect((await history()).some((item) => item.content === 'NEW_OWNER_IN_GROUP')).toBe(false)
})

async function scanStatus(id: string, token = owner.token) {
  return ok('GET', '/im/qq-scans/' + id, token)
}

it('creates a private, write-only third-party QQ scan and imports exactly one disabled bot', async () => {
  expect((await api('POST', '/im/qq-scans', undefined, {})).status).toBe(401)
  const scan = await ok('POST', '/im/qq-scans', owner.token, {})
  const sdk = scanAttempts.at(-1)!
  expect(sdk.options?.displayQrCodeToConsole).toBe(false)
  expect(sdk.options?.source).toBeUndefined()
  expect((await ok('POST', '/im/qq-scans', owner.token, {})).id).toBe(scan.id)
  expect((await api('GET', '/im/qq-scans/' + scan.id, outsider.token)).status).toBe(404)
  expect((await api('DELETE', '/im/qq-scans/' + scan.id, outsider.token)).status).toBe(404)
  await until(async () => {
    expect(await scanStatus(scan.id)).toMatchObject({
      status: 'waiting', authorizeUrl: expect.stringMatching(/^https:\/\/q\.qq\.com\/qqbot\/openclaw\/connect\.html\?/),
      qrPng: expect.stringMatching(/^data:image\/png;base64,/),
    })
  })
  const credentials = [{ appId: scannedAppId, appSecret: 'fixture-scanned-not-a-credential', userOpenid: 'not-the-owner' }]
  sdk.callbacks.onSuccess(credentials)
  sdk.callbacks.onSuccess(credentials)
  await until(async () => expect(await scanStatus(scan.id)).toMatchObject({ status: 'authorized', authorizeUrl: null, qrPng: null }))
  scannedConnection = (await scanStatus(scan.id)).connectionId
  const connections = (await ok('GET', '/im/connections', owner.token)).connections
  const scanned = connections.filter((row: { botId: string }) => row.botId === scannedAppId)
  expect(scanned).toEqual([expect.objectContaining({
    id: scannedConnection, qqMode: 'websocket', webhook: null, enabled: false, boundId: null,
    conversationId: null, hasSecret: true, allowVisitors: false,
  })])
  expect(JSON.stringify(scanned)).not.toMatch(/fixture-scanned|not-the-owner/)
  const row = await db.one<{ secret_enc: string }>(db.getDb(), 'SELECT secret_enc FROM im_connections WHERE id = ?', [scannedConnection])
  expect(row?.secret_enc).toBeTruthy()
  expect(row?.secret_enc).not.toBe(credentials[0]!.appSecret)
  expect(gatewayClients.has(scannedAppId)).toBe(false)
  expect((await api('PATCH', '/im/connections/' + scannedConnection + '/transport', owner.token, { enabled: true })).status).toBe(400)
})

it('cancels, expires and rate-limits scans and rejects a bot already owned by a different account', async () => {
  const account = await register('im_scan_spare')
  const start = () => ok('POST', '/im/qq-scans', account.token, {})
  const cancelled = await start()
  const first = scanAttempts.at(-1)!
  expect(await ok('DELETE', '/im/qq-scans/' + cancelled.id, account.token)).toMatchObject({ status: 'cancelled', authorizeUrl: null })
  first.callbacks.onSuccess([{ appId: '110000072', appSecret: 'fixture-cancelled-secret' }])
  expect(first.options?.signal?.aborted).toBe(true)

  const expiring = await start()
  const second = scanAttempts.at(-1)!
  await until(async () => expect((await scanStatus(expiring.id, account.token)).status).toBe('waiting'))
  second.callbacks.onQrExpired?.()
  second.callbacks.onSuccess([{ appId: '110000073', appSecret: 'fixture-expired-secret' }])
  await until(async () => expect(await scanStatus(expiring.id, account.token)).toMatchObject({ status: 'expired', authorizeUrl: null }))
  expect(second.options?.signal?.aborted).toBe(true)

  const duplicate = await start()
  const third = scanAttempts.at(-1)!
  await until(async () => expect((await scanStatus(duplicate.id, account.token)).status).toBe('waiting'))
  third.callbacks.onSuccess([{ appId: scannedAppId, appSecret: 'fixture-second-owner-secret' }])
  await until(async () => expect(await scanStatus(duplicate.id, account.token)).toMatchObject({ status: 'failed', connectionId: null }))
  expect((await ok('GET', '/im/connections', account.token)).connections).toEqual([])
  expect((await api('POST', '/im/qq-scans', account.token, {})).status).toBe(429)

  scanClock += 61_000
  const deadline = await start()
  const fourth = scanAttempts.at(-1)!
  await until(async () => expect((await scanStatus(deadline.id, account.token)).status).toBe('waiting'))
  scanClock += 181_000
  fourth.callbacks.onSuccess([{ appId: '110000074', appSecret: 'fixture-late-secret' }])
  expect(await scanStatus(deadline.id, account.token)).toMatchObject({ status: 'expired', authorizeUrl: null })
  expect((await ok('GET', '/im/connections', account.token)).connections).toEqual([])

  const turnedOff = await start()
  const fifth = scanAttempts.at(-1)!
  await until(async () => expect((await scanStatus(turnedOff.id, account.token)).status).toBe('waiting'))
  await ok('PATCH', '/admin/settings/im', admin.token, { enabled: false })
  fifth.callbacks.onSuccess([{ appId: '110000075', appSecret: 'fixture-disabled-secret' }])
  expect(await scanStatus(turnedOff.id, account.token)).toMatchObject({ status: 'cancelled', authorizeUrl: null })
  expect((await ok('GET', '/im/connections', account.token)).connections).toEqual([])
  await ok('PATCH', '/admin/settings/im', admin.token, { enabled: true })
  scanClock = 0
})

function gatewayFrame(name: string, kind: 'private' | 'group', sequence: number, content: string, sender = 'new_gateway_owner') {
  const body = JSON.parse(qqPayload(content, sender, kind === 'group' ? 'gateway_group' : undefined))
  return { ...body, s: sequence, d: { ...body.d, id: name } }
}

it('runs the scanned bot on outbound-only WSS, resumes durable dispatches, and excludes its webhook', async () => {
  const { env } = await import('../src/env')
  const savedUrl = env.PUBLIC_BASE_URL
  env.PUBLIC_BASE_URL = 'http://localhost:8787'
  try {
    const path = '/im/connections/' + scannedConnection
    await ok('PATCH', path, owner.token, {
      personaId, conversationId, whiteList: ['gateway_group'], allowVisitors: false,
    })
    await ok('PATCH', path + '/transport', owner.token, { enabled: true })
    await until(() => expect(gatewayClients.get(scannedAppId)).toBeDefined())
    const socket = gatewayClients.get(scannedAppId)!
    await until(() => expect(gatewayPings.has(socket)).toBe(true))
    expect(gatewayLog.find((entry) => entry.appId === scannedAppId)).toMatchObject({
      op: 2, d: { token: 'QQBot token-' + scannedAppId, intents: 1 << 25, shard: [0, 1] },
    })
    expect((await callback(qqPayload('wrong ingress'), { id: scannedConnection, bot: scannedAppId })).status).toBe(404)
    const { command } = await ok('POST', path + '/pairing', owner.token, { openid: 'new_gateway_owner' })
    const prePair = gatewayFrame('gateway_before_pair', 'private', 2, 'BEFORE_GATEWAY_PAIR', 'not-the-owner')
    socket.send(JSON.stringify(prePair))
    socket.send(JSON.stringify(gatewayFrame('gateway_pair', 'private', 3, command)))
    await until(async () => {
      const row = await db.one(db.getDb(), 'SELECT bound_id FROM im_connections WHERE id = ?', [scannedConnection])
      expect(row).toEqual({ bound_id: 'new_gateway_owner' })
    })
    const ownerMessage = gatewayFrame('gateway_owner_turn', 'private', 4, 'ORIGINAL_GATEWAY_PRIVATE_CHAT')
    socket.send(JSON.stringify(ownerMessage))
    await until(async () => expect((await history()).find((message) => message.content === 'ORIGINAL_GATEWAY_PRIVATE_CHAT')?.meta?.im?.status).toBe('sent'))
    expect(lastPrompt()).toContain('PRIVATE_PROFILE')

    const groupMessage = gatewayFrame('gateway_group_turn', 'group', 6, 'GATEWAY_GROUP_CONTEXT')
    onResume = (reconnected, frame) => {
      expect(frame.d).toMatchObject({ seq: 4, session_id: 'fixture-' + scannedAppId })
      // A replay of the same external ID can also arrive with a new packet sequence.
      reconnected.send(JSON.stringify({ ...ownerMessage, s: 5 }))
      reconnected.send(JSON.stringify(groupMessage))
      reconnected.send(JSON.stringify({ op: 0, t: 'RESUMED', s: 7, d: '' }))
    }
    await until(async () => {
      expect(await db.one(db.getDb(), 'SELECT last_seq FROM im_qq_gateway_sessions WHERE connection_id = ?', [scannedConnection]))
        .toEqual({ last_seq: 4 })
    })
    socket.send(JSON.stringify({ op: 7, d: null }))
    await until(() => expect(qqSends.filter((item) => item.body.msg_id === 'gateway_group_turn')).toHaveLength(1), 10_000)
    expect(lastPrompt()).not.toContain('PRIVATE_PROFILE')
    await until(async () => {
      expect(await db.one(db.getDb(), 'SELECT last_seq FROM im_qq_gateway_sessions WHERE connection_id = ?', [scannedConnection]))
        .toEqual({ last_seq: 7 })
    })
    expect(gatewayLog.filter((entry) => entry.appId === scannedAppId).map((entry) => entry.op)).toEqual([2, 6])
    expect(qqSends.filter((item) => item.body.msg_id === 'gateway_owner_turn')).toHaveLength(1)
    expect((await history()).filter((message) => message.content === 'ORIGINAL_GATEWAY_PRIVATE_CHAT')).toHaveLength(1)
    expect((await history()).some((message) => message.content === 'GATEWAY_GROUP_CONTEXT')).toBe(false)
    expect(await db.one(db.getDb(), 'SELECT id FROM im_events WHERE external_id = ?', ['gateway_before_pair'])).toBeUndefined()

    onResume = undefined
    await app.close()
    await startApp()
    await until(() => expect(gatewayLog.filter((entry) => entry.appId === scannedAppId).at(-1)).toMatchObject({ op: 6, d: { seq: 7 } }))
    const afterRestart = gatewayClients.get(scannedAppId)!
    const tokensBefore = qqTokens.filter((id) => id === scannedAppId).length
    afterRestart.close(4004)
    await until(() => {
      expect(gatewayClients.get(scannedAppId)).not.toBe(afterRestart)
      expect(gatewayLog.filter((entry) => entry.appId === scannedAppId).at(-1)).toMatchObject({ op: 2 })
    })
    expect(qqTokens.filter((id) => id === scannedAppId)).toHaveLength(tokensBefore + 1)
    const afterRefresh = gatewayClients.get(scannedAppId)!
    await ok('PATCH', '/admin/settings/im', admin.token, { enabled: false })
    await until(() => expect(afterRefresh.readyState).toBe(WebSocket.CLOSED))
    expect((await api('POST', '/im/qq-scans', owner.token, {})).status).toBe(409)
    await ok('PATCH', '/admin/settings/im', admin.token, { enabled: true })
    await until(() => expect(gatewayClients.get(scannedAppId)).not.toBe(afterRefresh))
    await ok('PATCH', path + '/transport', owner.token, { enabled: false })
    await until(() => expect(gatewayClients.get(scannedAppId)?.readyState).toBe(WebSocket.CLOSED))
  } finally {
    env.PUBLIC_BASE_URL = savedUrl
    onResume = undefined
  }
})

it('keeps manual WebSocket and optional signed webhook configuration available and blocks untrusted discovery URLs', async () => {
  const account = await register('im_manual_spare')
  const { qqGatewayUrl } = await import('../src/im/qq-gateway')
  for (const url of [
    'ws://api.sgroup.qq.com/websocket/', 'wss://user@api.sgroup.qq.com/websocket/', 'wss://api.sgroup.qq.com:9999/websocket/',
    'wss://api.sgroup.qq.com.example.org/websocket/', 'wss://127.0.0.1/websocket/', 'wss://api.sgroup.qq.com/other-path/',
  ]) expect(qqGatewayUrl(url)).toBeNull()
  const manual = await ok('POST', '/im/connections', account.token, {
    adapter: 'qq', label: '手动设置的腾讯机器人', botId: '110000071', secret: 'fixture-manual-not-a-secret',
  })
  expect(manual).toMatchObject({ qqMode: 'websocket', webhook: null, enabled: false })
  const old = (await ok('GET', '/im/connections', owner.token)).connections.find((row: { id: string }) => row.id === otherQqId)
  expect(old.qqMode).toBe('webhook')
  expect(old.webhook).toContain('/api/v1/im/qq/')
  expect(gatewayClients.has('110000002')).toBe(false)
  const path = '/im/connections/' + scannedConnection + '/transport'
  blockedDiscovery = true
  try {
    const attempts = gatewayLog.length
    await ok('PATCH', path, owner.token, { enabled: true })
    await until(async () => {
      expect(await db.one(db.getDb(), 'SELECT status FROM im_connections WHERE id = ?', [scannedConnection]))
        .toEqual({ status: 'qq_gateway_blocked' })
    })
    expect(gatewayLog).toHaveLength(attempts)
    await ok('PATCH', path, owner.token, { enabled: false, qqMode: 'webhook' })
    expect((await ok('PATCH', path, owner.token, { enabled: true })).webhook).toContain(scannedConnection)
    expect((await callback(qqPayload('back to signed webhook'), {
      id: scannedConnection, bot: scannedAppId, key: fixtureQqKey('fixture-scanned-not-a-credential'),
    })).status).toBe(200)
    expect(gatewayLog).toHaveLength(attempts)
  } finally {
    blockedDiscovery = false
  }
})

it('binds groups with a single-use code and honors whitelist and blacklist modes', async () => {
  const account = await register('im_group_bind')
  const groupProviderId = (await ok('POST', '/ai/providers', account.token, {
    name: '群配对模型', baseUrl: 'http://127.0.0.1:' + (upstream.address() as { port: number }).port + '/v1',
    model: 'test', keyLocation: 'server', apiKey: 'fixture-model-key',
  })).provider.id
  const groupPersonaId = (await ok('POST', '/ai/personas', account.token, {
    name: '群配对角色', systemPrompt: 'GROUP_PROFILE', providerId: groupProviderId,
  })).persona.id
  const groupConversationId = (await ok('GET', '/conversations', account.token)).conversations
    .find((item: { aiPersonaId: string }) => item.aiPersonaId === groupPersonaId).id
  const appId = '110000088'
  const secret = 'fixture-group-bind-secret'
  const created = await ok<{ id: string }>('POST', '/im/connections', account.token, {
    adapter: 'qq', botId: appId, label: '群配对测试', secret, qqMode: 'webhook',
  })
  const path = '/im/connections/' + created.id
  const target = 'group_BOUND'
  const other = 'group_UNLISTED'
  const send = (content: string, group: string) => callback(qqPayload(content, 'group_sender', group), {
    id: created.id, bot: appId, key: fixtureQqKey(secret),
  })
  const events = async () => (await ok<{ events: Array<{ status: string }> }>(
    'GET', path + '/events', account.token)).events.length
  const groups = async () => (await db.one<{ groups: string[] }>(db.getDb(),
    'SELECT groups FROM im_connections WHERE id = ?', [created.id]))!.groups
  const mode = async () => (await ok<{ connections: Array<{ groupMode: string }> }>(
    'GET', '/im/connections', account.token)).connections.find((item: { id: string }) => item.id === created.id)?.groupMode

  // An empty whitelist ignores every group, including the one we want to bind.
  await ok('PATCH', path, account.token, {
    personaId: groupPersonaId, conversationId: groupConversationId, whiteList: [], allowVisitors: false,
  })
  await ok('PATCH', path + '/transport', account.token, { enabled: true })
  const initial = await events()
  await send('GROUP_IGNORED', target)
  expect(await events()).toBe(initial)

  const pairing = await ok<{ command: string; expiresAt: number }>('POST', path + '/group-pairing', account.token, {})
  expect(pairing.command).toMatch(/^\/绑定群 [0-9a-f]{24}$/)
  expect(pairing.expiresAt).toBeGreaterThan(Date.now())
  await send(pairing.command, target)
  await until(async () => expect(await groups()).toContain(target))
  expect(await mode()).toBe('whitelist')

  // The code is single-use and cannot be reused for another group.
  await send(pairing.command, other)
  expect(await groups()).toEqual([target])

  // Whitelisted group is processed, unlisted group stays ignored.
  const listed = await events()
  await send('GROUP_WHITELISTED', target)
  expect(await events()).toBe(listed + 1)
  const unlisted = await events()
  await send('GROUP_NOT_LISTED', other)
  expect(await events()).toBe(unlisted)

  // Blacklist mode flips the rule: listed group is ignored, unlisted group is processed.
  await ok('PATCH', path, account.token, {
    personaId: groupPersonaId, conversationId: groupConversationId,
    whiteList: [target], allowVisitors: false, groupMode: 'blacklist',
  })
  expect(await mode()).toBe('blacklist')
  const switched = await events()
  await send('GROUP_BLACKLISTED', target)
  expect(await events()).toBe(switched)
  await send('GROUP_ALLOWED', other)
  expect(await events()).toBe(switched + 1)

  await ok('DELETE', path + '/group-pairing', account.token)
  await ok('PATCH', path + '/transport', account.token, { enabled: false })
})
