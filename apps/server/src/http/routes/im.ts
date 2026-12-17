import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { all, getDb, one, type DB } from '../../db'
import { withTx } from '../../db/tx'
import { decryptSecret } from '../../util/crypto'
import { err } from '../../util/errors'
import { imGate } from '../../im/gate'
import { QqScanService } from '../../im/qq-scan'
import { WeixinScanService } from '../../im/weixin-scan'
import { clearGroupPairing, clearPairing, connection, createConnection, deleteConnection, enqueue, issueGroupPairing,
  issuePairing, ownedConnection, IM_CONNECTION_LIMIT, publicConnection, updateRouting, updateTransport,
  type Connection } from '../../im/store'
import { changeSharedFact, readSharedSettings, updateSharedSettings } from '../../im/shared-facts'
import { object, qqHandshake, qqMessage, verifyQq } from '../../im/protocol'
import { requireUserId } from '../plugins/auth'
import { parse } from '../plugins/validate'

const id = z.string().min(1).max(128)
const secret = z.string().min(8).max(256).regex(/^[!-~]+$/, '凭证须为可见 ASCII 字符')
const qqMode = z.enum(['websocket', 'webhook'])
const fact = z.string().trim().min(1).max(500)
const create = z.strictObject({
  label: z.string().trim().min(1).max(80), adapter: z.enum(['onebot11', 'qq']),
  botId: z.string().trim().min(1).max(20), endpoint: z.string().max(300).optional(),
  secret, sandbox: z.boolean().default(true), qqMode: qqMode.optional(),
})
const transport = z.strictObject({
  enabled: z.boolean().optional(), secret: z.union([secret, z.literal('')]).optional(), label: z.string().trim().min(1).max(80).optional(),
  endpoint: z.string().max(300).optional(), sandbox: z.boolean().optional(), qqMode: qqMode.optional(),
})
const routing = z.strictObject({
  personaId: id, conversationId: id, whiteList: z.array(id).max(50), allowVisitors: z.boolean(),
  groupMode: z.enum(['whitelist', 'blacklist']).default('whitelist'),
})
const settings = z.object({ mode: z.enum(['isolated', 'shared']), publicPrompt: z.string().trim().max(3000) })

async function requireImOwner(db: DB, request: FastifyRequest): Promise<string> {
  const owner = await requireUserId(request)
  if (!(await one(db, "SELECT id FROM users WHERE id = ? AND status = 'active' AND is_bot = 0", [owner]))) {
    throw err.unauthenticated('账号不可用')
  }
  return owner
}

export async function imManagementRoutes(app: FastifyInstance, options: {
  connect?: ConstructorParameters<typeof QqScanService>[1]
  now?: () => number
  weixinFetch?: typeof fetch
  weixinNow?: () => number
}): Promise<void> {
  const db = getDb()
  const scans = new QqScanService(db, options.connect, options.now)
  const weixinScans = new WeixinScanService(db, options.weixinFetch, options.weixinNow)
  app.addHook('onClose', async () => {
    await Promise.allSettled([scans.close(), weixinScans.close()])
  })
  app.post('/im/qq-scans', async (request, reply) => {
    reply.header('cache-control', 'no-store')
    return reply.code(201).send(await scans.start(await requireImOwner(db, request)))
  })
  app.get<{ Params: { id: string } }>('/im/qq-scans/:id', async (request, reply) => {
    reply.header('cache-control', 'no-store')
    return scans.get(await requireImOwner(db, request), parse(id, request.params.id))
  })
  app.delete<{ Params: { id: string } }>('/im/qq-scans/:id', async (request, reply) => {
    reply.header('cache-control', 'no-store')
    return scans.cancel(await requireImOwner(db, request), parse(id, request.params.id))
  })
  app.post('/im/weixin-scans', async (request, reply) => {
    reply.header('cache-control', 'no-store')
    return reply.code(201).send(await weixinScans.start(await requireImOwner(db, request)))
  })
  app.get<{ Params: { id: string } }>('/im/weixin-scans/:id', async (request, reply) => {
    reply.header('cache-control', 'no-store')
    return weixinScans.get(await requireImOwner(db, request), parse(id, request.params.id))
  })
  app.delete<{ Params: { id: string } }>('/im/weixin-scans/:id', async (request, reply) => {
    reply.header('cache-control', 'no-store')
    return weixinScans.cancel(await requireImOwner(db, request), parse(id, request.params.id))
  })
  app.post<{ Params: { id: string } }>('/im/weixin-scans/:id/verify-code', async (request, reply) => {
    reply.header('cache-control', 'no-store')
    const body = parse(z.strictObject({ code: z.string().trim().min(1).max(16).regex(/^\d+$/, '请输入数字验证码') }), request.body)
    return weixinScans.submitVerifyCode(await requireImOwner(db, request), parse(id, request.params.id), body.code)
  })
  app.post('/im/connections', async (request, reply) => {
    const owner = await requireImOwner(db, request)
    const row = await createConnection(db, owner, parse(create, request.body))
    return reply.code(201).send(row)
  })
  app.patch<{ Params: { id: string } }>('/im/connections/:id/transport', async (request) => {
    const owner = await requireImOwner(db, request)
    return updateTransport(db, request.params.id, owner, parse(transport, request.body))
  })

  app.get('/im/connections', async (request) => {
    const owner = await requireImOwner(db, request)
    const { enabled } = await imGate(db)
    return {
      enabled,
      connectionLimit: IM_CONNECTION_LIMIT,
      connections: (await all<Connection>(db, 'SELECT * FROM im_connections WHERE owner_id = ? ORDER BY label, id', [owner]))
        .map((row) => publicConnection(row, enabled)),
      sessions: await all<{ id: string; personaId: string; name: string; personaName: string; avatarUrl: string | null }>(db, `
        SELECT c.id, p.id AS "personaId", c.name, p.name AS "personaName", p.avatar_url AS "avatarUrl"
        FROM conversations c JOIN ai_personas p ON p.id = c.ai_persona_id AND p.owner_id = c.ai_owner_user_id
        JOIN conversation_members m ON m.conversation_id = c.id AND m.user_id = c.ai_owner_user_id
        WHERE c.ai_owner_user_id = ? AND c.type = 'ai' AND c.deleted_at IS NULL AND m.left_at IS NULL
          AND p.is_system = 0 AND p.deleted_at IS NULL ORDER BY c.updated_at DESC`, [owner]),
    }
  })
  app.patch<{ Params: { id: string } }>('/im/connections/:id', async (request) => {
    const owner = await requireImOwner(db, request)
    return updateRouting(db, request.params.id, owner, parse(routing, request.body))
  })
  app.post<{ Params: { id: string } }>('/im/connections/:id/pairing', async (request, reply) => {
    const owner = await requireImOwner(db, request)
    const data = parse(z.strictObject({ qq: id.optional(), openid: id.optional(), replaceBoundId: id.optional() }), request.body ?? {})
    reply.header('cache-control', 'no-store')
    return issuePairing(db, request.params.id, owner, data)
  })
  app.delete<{ Params: { id: string } }>('/im/connections/:id/pairing', async (request) => {
    await clearPairing(db, request.params.id, await requireImOwner(db, request))
    return { ok: true }
  })
  app.post<{ Params: { id: string } }>('/im/connections/:id/group-pairing', async (request, reply) => {
    const owner = await requireImOwner(db, request)
    reply.header('cache-control', 'no-store')
    return issueGroupPairing(db, request.params.id, owner)
  })
  app.delete<{ Params: { id: string } }>('/im/connections/:id/group-pairing', async (request) => {
    await clearGroupPairing(db, request.params.id, await requireImOwner(db, request))
    return { ok: true }
  })
  app.delete<{ Params: { id: string } }>('/im/connections/:id', async (request) => {
    await deleteConnection(db, request.params.id, await requireImOwner(db, request))
    return { ok: true }
  })
  app.get<{ Params: { id: string } }>('/im/connections/:id/events', async (request) => {
    const row = await ownedConnection(db, request.params.id, await requireImOwner(db, request))
    return { events: await all(db, `SELECT id, kind, status, reason, received_at AS "receivedAt",
        delivery_id AS "deliveryId", conversation_id AS "conversationId"
      FROM im_events WHERE connection_id = ? AND status <> 'ignored' ORDER BY received_at DESC, id DESC LIMIT 30`, [row.id]) }
  })
  app.get<{ Params: { id: string } }>('/im/personas/:id', async (request) =>
    readSharedSettings(db, await requireImOwner(db, request), request.params.id))
  app.patch<{ Params: { id: string } }>('/im/personas/:id', async (request) => {
    await updateSharedSettings(db, await requireImOwner(db, request), request.params.id, parse(settings, request.body))
    return { ok: true }
  })
  app.post<{ Params: { id: string } }>('/im/personas/:id/facts', async (request) => {
    const owner = await requireImOwner(db, request)
    const input = parse(z.object({ content: fact.optional(), replaces: id.optional(), proposalId: id.optional() })
      .refine((value) => Boolean(value.content || value.replaces || value.proposalId)), request.body)
    await changeSharedFact(db, owner, request.params.id, input)
    return { ok: true }
  })
}

export async function qqWebhookRoutes(app: FastifyInstance): Promise<void> {
  // This parser is encapsulated. All other APIs keep their existing JSON behavior.
  app.removeContentTypeParser('application/json')
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, raw, done) => done(null, raw))
  app.post<{ Params: { id: string }; Body: Buffer }>('/im/qq/:id', { bodyLimit: 128 * 1024 }, async (request, reply) => {
    const db = getDb()
    const gate = await imGate(db)
    if (!gate.enabled) throw err.notFound('回调不存在')
    const row = await connection(db, request.params.id)
    if (!row?.enabled || row.qq_mode !== 'webhook'
        || !(await one(db, "SELECT id FROM users WHERE id = ? AND status = 'active'", [row.owner_id]))) {
      throw err.notFound('回调不存在')
    }
    if (!Buffer.isBuffer(request.body)) throw err.validation('需要 JSON 回调')
    const appId = request.headers['x-bot-appid']
    if (appId !== undefined && appId !== row.bot_id) throw err.unauthenticated('回调机器人不匹配')
    let frame: Record<string, unknown>
    let plaintext: string
    try {
      plaintext = decryptSecret(row.secret_enc)
    } catch {
      throw err.internal('QQ 回调凭证不可用')
    }
    try {
      frame = object(JSON.parse(request.body.toString('utf8')))
    } catch {
      throw err.validation('无效的 JSON 回调')
    }
    if (frame.op === 13) {
      if (appId !== row.bot_id) throw err.unauthenticated('回调机器人不匹配')
      const handshake = qqHandshake(plaintext, frame.d)
      if (!handshake) throw err.validation('无效的 QQ 回调验证请求')
      const verified = await withTx(db, async (tx) => {
        const current = await imGate(tx, 'share')
        if (!current.enabled || current.revision !== gate.revision) return null
        return one(tx, `UPDATE im_connections SET status = CASE WHEN status = 'waiting' THEN 'verified' ELSE status END
          WHERE id = ? AND revision = ? AND enabled RETURNING id`, [row.id, row.revision])
      })
      if (!verified) throw err.notFound('回调不存在')
      return reply.send(handshake)
    }
    if (!verifyQq(plaintext, request.body, request.headers['x-signature-timestamp'],
      request.headers['x-signature-ed25519'], Date.now())) throw err.unauthenticated('QQ 回调签名无效')
    const incoming = qqMessage(frame)
    if (incoming) {
      let result: Awaited<ReturnType<typeof enqueue>>
      try {
        result = await enqueue(db, row, incoming, gate.revision)
      } catch {
        // Return a retryable response with a fixed message. Never log the callback body or DB parameters.
        return reply.code(503).send({ error: { code: 'IM_QUEUE_UNAVAILABLE', message: 'IM 队列暂不可用' } })
      }
      if (result === 'closed') throw err.notFound('回调不存在')
    }
    return reply.send({ op: 12 })
  })
}
