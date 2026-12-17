import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { testDatabaseUrl } from './helpers/pg'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-im-wx-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'

const wxBotId = 'wx-bot@im.bot'
const wxOwner = 'owner_wx@im.wechat'
const wxToken = 'fixture-weixin-bot-token-123456'
const wxBase = 'https://ilinkai.weixin.qq.com'

let app: FastifyInstance
let origin: string
let db: typeof import('../src/db')
let admin: { id: string; token: string }
let owner: { id: string; token: string }
let providerId: string
let personaId: string
let conversationId: string
let connectionId: string

const upstream = createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => { body += chunk })
  req.on('end', () => {
    if (!req.url?.endsWith('/chat/completions')) return res.writeHead(404).end()
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      choices: [{ message: { content: '微信回复。' } }],
    }))
  })
})

const wxInbound: Array<Record<string, unknown>> = []
const wxSends: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = []
const wxQrCalls: string[] = []
let updateSerial = 0
let qrStatusCalls = 0
let qrVerified = false

function delay(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'))
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

const weixinFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input))
  const signal = init?.signal
  if (url.pathname === '/ilink/bot/get_bot_qrcode') {
    wxQrCalls.push(url.href)
    return Response.json({ qrcode: 'qr-fixture', qrcode_img_content: 'https://weixin.qq.com/clawbot?qr=fixture' })
  }
  if (url.pathname === '/ilink/bot/get_qrcode_status') {
    qrStatusCalls++
    if (url.searchParams.get('verify_code')) {
      qrVerified = true
      return Response.json({
        status: 'confirmed', bot_token: wxToken, ilink_bot_id: wxBotId,
        baseurl: wxBase, ilink_user_id: wxOwner,
      })
    }
    if (qrStatusCalls === 1) return Response.json({ status: 'wait' })
    return Response.json({ status: 'need_verifycode' })
  }
  if (url.pathname === '/ilink/bot/getupdates') {
    const body = JSON.parse(String(init?.body)) as { get_updates_buf?: string }
    for (let i = 0; i < 20 && !wxInbound.length; i++) await delay(80, signal)
    const msgs = wxInbound.splice(0, wxInbound.length)
    return Response.json({
      ret: 0, msgs,
      get_updates_buf: msgs.length ? 'buf-' + (++updateSerial) : body.get_updates_buf ?? '',
    })
  }
  if (url.pathname === '/ilink/bot/sendmessage') {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    wxSends.push({ url: url.href, headers: new Headers(init?.headers), body })
    return Response.json({ ret: 0, message_id: 'wx-out-' + wxSends.length })
  }
  return new Response('not found', { status: 404 })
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

async function until(check: () => void | Promise<void>, timeout = 8000) {
  return vi.waitFor(check, { timeout, interval: 40 })
}

function wxMessage(content: string, options: { id?: string; context?: string; from?: string } = {}) {
  return {
    message_id: options.id ?? 'wx-in-' + (updateSerial + 1) + '-' + Date.now(),
    from_user_id: options.from ?? wxOwner,
    to_user_id: wxBotId,
    message_type: 1,
    message_state: 2,
    context_token: options.context ?? 'ctx-1',
    create_time_ms: Date.now(),
    item_list: [{ type: 1, text_item: { text: content } }],
  }
}

const sentTexts = () => wxSends.map((item) => {
  const msg = item.body.msg as { item_list?: Array<{ text_item?: { text?: string } }> }
  return msg.item_list?.[0]?.text_item?.text
})

beforeAll(async () => {
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const { buildApp } = await import('../src/app')
  db = await import('../src/db')
  app = await buildApp({ weixinFetch })
  origin = await app.listen({ host: '127.0.0.1', port: 0 })
  admin = await register('wx_admin')
  owner = await register('wx_owner')
  expect(await ok('GET', '/admin/settings/im', admin.token)).toEqual({ enabled: false })
  expect((await api('POST', '/im/weixin-scans', owner.token, {})).status).toBe(409)
  await ok('PATCH', '/admin/settings/im', admin.token, { enabled: true })
  providerId = (await ok('POST', '/ai/providers', owner.token, {
    name: 'Mock model', baseUrl: 'http://127.0.0.1:' + (upstream.address() as { port: number }).port + '/v1',
    model: 'test', keyLocation: 'server', apiKey: 'fixture-model-key',
  })).provider.id
  personaId = (await ok('POST', '/ai/personas', owner.token, {
    name: '测试角色', systemPrompt: 'WX_PROFILE', providerId,
  })).persona.id
  const list = await ok('GET', '/conversations', owner.token)
  conversationId = list.conversations.find((item: { aiPersonaId: string }) => item.aiPersonaId === personaId).id
})

afterAll(async () => {
  await app?.close()
  await db?.closeDb()
  upstream.closeAllConnections()
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
  rmSync(dataDir, { recursive: true, force: true })
})

it('scans a Weixin ClawBot QR, asks for the phone code and stores a disabled connection', async () => {
  const started = await ok<{ id: string; status: string }>('POST', '/im/weixin-scans', owner.token, {})
  expect(started.status).toBe('starting')
  expect(wxQrCalls[0]).toContain('/ilink/bot/get_bot_qrcode?bot_type=3')
  let scan: { status: string; qrPng: string | null } = started as never
  await until(async () => {
    scan = await ok('GET', '/im/weixin-scans/' + started.id, owner.token)
    expect(scan.status).toBe('need_verifycode')
  })
  expect(scan.qrPng).toMatch(/^data:image\/png;base64,/)
  expect((await api('POST', `/im/weixin-scans/${started.id}/verify-code`, owner.token, { code: 'abc' })).status).toBe(400)
  const afterCode = await ok<{ status: string }>('POST', `/im/weixin-scans/${started.id}/verify-code`, owner.token, { code: '123456' })
  expect(afterCode.status).toBe('scaned')
  let authorized: { status: string; connectionId: string | null } = { status: '', connectionId: null }
  await until(async () => {
    authorized = await ok('GET', '/im/weixin-scans/' + started.id, owner.token)
    expect(authorized.status).toBe('authorized')
    expect(authorized.connectionId).toBeTruthy()
  })
  expect(qrVerified).toBe(true)
  connectionId = authorized.connectionId!
  const list = await ok<{ connections: Array<Record<string, unknown>> }>('GET', '/im/connections', owner.token)
  const row = list.connections.find((item) => item.id === connectionId)!
  expect(row.adapter).toBe('weixin')
  expect(row.botId).toBe(wxBotId)
  expect(row.endpoint).toBe(wxBase)
  expect(row.enabled).toBe(false)
  expect(row.hasSecret).toBe(true)
  expect(row.secret).toBeUndefined()
  const stored = await db.one<{ secret_enc: string }>(db.getDb(), 'SELECT secret_enc FROM im_connections WHERE id = ?', [connectionId])
  expect(stored?.secret_enc).toBeTruthy()
  expect(stored?.secret_enc).not.toContain(wxToken)
})

it('treats private Weixin chats as the owner without pairing and mirrors them into NenoChat', async () => {
  expect((await api('PATCH', '/im/connections/' + connectionId, owner.token, {
    personaId, conversationId, whiteList: ['group_1'], allowVisitors: false,
  })).status).toBe(400)
  await ok('PATCH', '/im/connections/' + connectionId, owner.token, {
    personaId, conversationId, whiteList: [], allowVisitors: false,
  })
  const enabled = await ok<{ enabled: boolean }>('PATCH', '/im/connections/' + connectionId + '/transport', owner.token, { enabled: true })
  expect(enabled.enabled).toBe(true)
  await until(async () => {
    const list = await ok<{ connections: Array<{ id: string; status: string }> }>('GET', '/im/connections', owner.token)
    expect(list.connections.find((item) => item.id === connectionId)?.status).toBe('connected')
  })
  expect((await api('POST', `/im/connections/${connectionId}/pairing`, owner.token, {})).status).toBe(400)

  wxInbound.push(wxMessage('你好呀', { id: 'wx-msg-1', context: 'ctx-1' }))
  await until(async () => {
    expect(sentTexts().at(-1)).toBe('微信回复。')
  })
  const paired = await ok<{ connections: Array<{ id: string; boundId: string | null }> }>('GET', '/im/connections', owner.token)
  expect(paired.connections.find((item) => item.id === connectionId)?.boundId).toBe(wxOwner)
  const send = wxSends.at(-1)!
  const msg = send.body.msg as { to_user_id: string; message_type: number; message_state: number; context_token: string }
  expect(msg.to_user_id).toBe(wxOwner)
  expect(msg.message_type).toBe(2)
  expect(msg.message_state).toBe(2)
  expect(msg.context_token).toBe('ctx-1')
  const context = await db.one<{ context_token: string }>(db.getDb(),
    'SELECT context_token FROM im_weixin_contexts WHERE connection_id = ? AND user_id = ?', [connectionId, wxOwner])
  expect(context?.context_token).toBe('ctx-1')
  let messages: { messages: Array<{ senderType: string; content: string; meta?: { im?: { adapter: string; direction: string } } }> } = { messages: [] }
  await until(async () => {
    messages = await ok('GET', '/conversations/' + conversationId + '/messages?limit=50', owner.token)
    expect(messages.messages.some((item) => item.content === '微信回复。')).toBe(true)
  })
  const inbound = messages.messages.find((item) => item.content === '你好呀')
  expect(inbound?.meta?.im?.adapter).toBe('weixin')
  expect(inbound?.meta?.im?.direction).toBe('inbound')
  const outbound = messages.messages.find((item) => item.content === '微信回复。')
  expect(outbound?.meta?.im?.adapter).toBe('weixin')
  expect(outbound?.meta?.im?.direction).toBe('outbound')
})

it('sends proactive messages to bound IM connections and records missing Weixin context', async () => {
  const { deliverProactiveToIm } = await import('../src/im/proactive')
  const ownerId = (await db.one<{ owner_id: string }>(db.getDb(), 'SELECT owner_id FROM ai_personas WHERE id = ?', [personaId]))!.owner_id
  const beforeCount = (await db.one<{ c: number }>(db.getDb(), 'SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?', [conversationId]))!.c
  const beforeSends = wxSends.length
  const queued = await deliverProactiveToIm(db.getDb(), {
    ownerId, conversationId, personaId, segments: ['早安呀', '今天也要开心'], messageIds: ['pro-1', 'pro-2'],
  })
  expect(queued).toBe(2)
  await until(() => {
    expect(wxSends.length).toBeGreaterThanOrEqual(beforeSends + 2)
    expect(sentTexts().slice(-2)).toEqual(['早安呀', '今天也要开心'])
  })
  for (const send of wxSends.slice(-2)) {
    const msg = send.body.msg as { to_user_id: string; context_token: string }
    expect(msg.to_user_id).toBe(wxOwner)
    expect(msg.context_token).toBe('ctx-1')
  }
  const afterCount = (await db.one<{ c: number }>(db.getDb(), 'SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?', [conversationId]))!.c
  expect(afterCount).toBe(beforeCount)
  await until(async () => {
    const rows = await db.all<{ status: string; reason: string | null }>(db.getDb(),
      "SELECT status, reason FROM im_events WHERE connection_id = ? AND scope = 'proactive'", [connectionId])
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.status === 'sent')).toBe(true)
  })

  await db.run(db.getDb(), 'DELETE FROM im_weixin_contexts WHERE connection_id = ?', [connectionId])
  const beforeMissing = wxSends.length
  expect(await deliverProactiveToIm(db.getDb(), {
    ownerId, conversationId, personaId, segments: ['没有上下文'], messageIds: ['pro-3'],
  })).toBe(1)
  await until(async () => {
    const row = await db.one<{ status: string; reason: string | null }>(db.getDb(),
      "SELECT status, reason FROM im_events WHERE connection_id = ? AND external_id = ?", [connectionId, 'proactive:pro-3'])
    expect(row?.status).toBe('failed')
    expect(row?.reason).toBe('weixin_context_missing')
  })
  expect(wxSends.length).toBe(beforeMissing)
  const events = await ok<{ events: Array<{ status: string; reason: string | null }> }>(
    'GET', '/im/connections/' + connectionId + '/events', owner.token)
  expect(events.events.some((item) => item.reason === 'weixin_context_missing')).toBe(true)

  await ok('PATCH', '/admin/settings/im', admin.token, { enabled: false })
  expect(await deliverProactiveToIm(db.getDb(), {
    ownerId, conversationId, personaId, segments: ['停用后不发送'], messageIds: ['pro-4'],
  })).toBe(0)
})
