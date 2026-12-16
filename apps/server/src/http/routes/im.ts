import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { all, getDb, run } from '../../db'
import { decryptSecret } from '../../util/crypto'
import { err } from '../../util/errors'
import { bridgeEnabled, clearPairing, connection, createConnection, enqueue, issuePairing, ownedConnection,
  publicConnection, updateRouting, updateTransport, type Connection } from '../../im/store'
import { changeSharedFact, readSharedSettings, updateSharedSettings } from '../../im/shared-facts'
import { object, qqHandshake, qqMessage, verifyQq } from '../../im/protocol'
import { requireAdmin, requireUserId } from '../plugins/auth'
import { parse } from '../plugins/validate'

const id = z.string().min(1).max(128)
const secret = z.string().min(8).max(256).regex(/^[!-~]+$/, '凭证须为可见 ASCII 字符')
const fact = z.string().trim().min(1).max(500)
const create = z.object({
  ownerId: id, label: z.string().trim().min(1).max(80), adapter: z.enum(['onebot11', 'qq']),
  botId: z.string().trim().min(1).max(20), endpoint: z.string().max(300).optional(),
  secret, sandbox: z.boolean().default(true),
})
const transport = z.object({
  enabled: z.boolean(), secret: secret.optional(), label: z.string().trim().min(1).max(80).optional(),
  endpoint: z.string().max(300).optional(),
})
const routing = z.object({
  personaId: id, conversationId: id, whiteList: z.array(id).max(50), allowVisitors: z.boolean(),
})
const settings = z.object({ mode: z.enum(['isolated', 'shared']), publicPrompt: z.string().trim().max(3000) })

export async function imManagementRoutes(app: FastifyInstance): Promise<void> {
  const db = getDb()
  app.get('/admin/im/connections', async (request) => {
    await requireAdmin(request)
    return { enabled: bridgeEnabled(), connections: (await all<Connection>(db,
      'SELECT * FROM im_connections ORDER BY label, id')).map((row) => publicConnection(row, true)) }
  })
  app.post('/admin/im/connections', async (request, reply) => {
    await requireAdmin(request)
    const row = await createConnection(db, parse(create, request.body))
    return reply.code(201).send(row)
  })
  app.patch<{ Params: { id: string } }>('/admin/im/connections/:id', async (request) => {
    await requireAdmin(request)
    return updateTransport(db, request.params.id, parse(transport, request.body))
  })

  app.get('/im/connections', async (request) => {
    const owner = await requireUserId(request)
    return {
      enabled: bridgeEnabled(),
      connections: (await all<Connection>(db, 'SELECT * FROM im_connections WHERE owner_id = ? ORDER BY label, id', [owner]))
        .map((row) => publicConnection(row)),
      sessions: await all<{ id: string; personaId: string; name: string; personaName: string }>(db, `
        SELECT c.id, p.id AS "personaId", c.name, p.name AS "personaName"
        FROM conversations c JOIN ai_personas p ON p.id = c.ai_persona_id AND p.owner_id = c.ai_owner_user_id
        JOIN conversation_members m ON m.conversation_id = c.id AND m.user_id = c.ai_owner_user_id
        WHERE c.ai_owner_user_id = ? AND c.type = 'ai' AND c.deleted_at IS NULL AND m.left_at IS NULL
          AND p.is_system = 0 AND p.deleted_at IS NULL ORDER BY c.updated_at DESC`, [owner]),
    }
  })
  app.patch<{ Params: { id: string } }>('/im/connections/:id', async (request) => {
    const owner = await requireUserId(request)
    return updateRouting(db, request.params.id, owner, parse(routing, request.body))
  })
  app.post<{ Params: { id: string } }>('/im/connections/:id/pairing', async (request, reply) => {
    const owner = await requireUserId(request)
    const data = parse(z.object({ qq: id.optional() }), request.body ?? {})
    reply.header('cache-control', 'no-store')
    return issuePairing(db, request.params.id, owner, data.qq)
  })
  app.delete<{ Params: { id: string } }>('/im/connections/:id/pairing', async (request) => {
    await clearPairing(db, request.params.id, await requireUserId(request))
    return { ok: true }
  })
  app.get<{ Params: { id: string } }>('/im/connections/:id/events', async (request) => {
    const row = await ownedConnection(db, request.params.id, await requireUserId(request))
    return { events: await all(db, `SELECT id, kind, status, reason, received_at AS "receivedAt",
        delivery_id AS "deliveryId", conversation_id AS "conversationId"
      FROM im_events WHERE connection_id = ? AND status <> 'ignored' ORDER BY received_at DESC, id DESC LIMIT 30`, [row.id]) }
  })
  app.get<{ Params: { id: string } }>('/im/personas/:id', async (request) =>
    readSharedSettings(db, await requireUserId(request), request.params.id))
  app.patch<{ Params: { id: string } }>('/im/personas/:id', async (request) => {
    await updateSharedSettings(db, await requireUserId(request), request.params.id, parse(settings, request.body))
    return { ok: true }
  })
  app.post<{ Params: { id: string } }>('/im/personas/:id/facts', async (request) => {
    const owner = await requireUserId(request)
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
    if (!bridgeEnabled()) throw err.notFound('回调不存在')
    const row = await connection(db, request.params.id)
    if (!row?.enabled || row.adapter !== 'qq') throw err.notFound('回调不存在')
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
      await run(db, "UPDATE im_connections SET status = 'verified' WHERE id = ? AND revision = ? AND last_event_at IS NULL",
        [row.id, row.revision])
      return reply.send(handshake)
    }
    if (!verifyQq(plaintext, request.body, request.headers['x-signature-timestamp'],
      request.headers['x-signature-ed25519'], Date.now())) throw err.unauthenticated('QQ 回调签名无效')
    const incoming = qqMessage(frame)
    if (incoming) {
      try {
        await enqueue(db, row, incoming)
      } catch {
        // Return a retryable response with a fixed message. Never log the callback body or DB parameters.
        return reply.code(503).send({ error: { code: 'IM_QUEUE_UNAVAILABLE', message: 'IM 队列暂不可用' } })
      }
    }
    return reply.send({ op: 12 })
  })
}
