import * as propertyBusiness from '../../services/world-property-business'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { FastifyInstance } from 'fastify'
import {
  ApplyJobSchema,
  BindWorldSchema,
  CreateWorldFromDefinitionSchema,
  CreateWorldSchema,
  GenerateWorldSchema,
  WorldDefinitionSchema,
  MentionQuerySchema,
  MoveSchema,
  UpdateWorldClockSchema,
  JumpWorldClockSchema,
  PurchaseSchema,
  WorldQuerySchema,
  listWorldTemplates,
} from '@nenochat/shared'
import { all, getDb, one, run } from '../../db'
import { withTx } from '../../db/tx'
import type { WorldRow } from '../../db/repo/world'
import { lockWorldDefinition } from '../../services/world-definition-lock'
import { lockWorldClock, snapshotWorldClock } from '../../services/world-clock'
import { nextWorldClockOccurrence } from '../../services/world-clock-math'
import { parse } from '../plugins/validate'
import { requireUserId } from '../plugins/auth'
import { rateLimit } from '../plugins/rate-limit'
import * as aiRepo from '../../db/repo/ai'
import * as repo from '../../db/repo/world'
import * as worldService from '../../services/world-service'
import * as worldGenerator from '../../services/world-generator'
import { err } from '../../util/errors'
import { readWorldChatScene } from '../../services/world-chat-scene'
import { readOwnedClock, updateOwnedClock } from '../../services/world-clock'
import { previewWorldClock } from '../../services/world-clock-preview'
import { readReceiptOptions } from '../../services/world-action-options'
import { inviteHousehold, listHouseholds, retireHousehold, transferHouseholdItem } from '../../services/world-household'

/**
 * World 的读写接口。
 * 地图与钱包是只读观察面；真正的状态变更（购买、移动）都经 world-service 的事务。
 */
export async function worldRoutes(app: FastifyInstance): Promise<void> {
  const db = getDb()

  app.get('/world/:worldId/properties', async request => {
    const ownerId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    return propertyBusiness.listProperties(db, worldId, ownerId)
  })
  app.post('/world/:worldId/properties/:locationId/claim', async request => {
    const ownerId = await requireUserId(request)
    const { worldId, locationId } = request.params as { worldId: string; locationId: string }
    const input = parse(z.object({ actorId: z.string().min(1), confirm: z.literal(true), expected: z.object({ mode: z.enum(['rent', 'buyout']), amount: z.number().int().nonnegative(), period: z.enum(['daily', 'weekly', 'monthly']).nullable() }) }), request.body)
    return propertyBusiness.claimProperty(db, worldId, ownerId, locationId, input.actorId, input.expected)
  })
  app.post('/world/:worldId/property-claims/:claimId/renew', async request => {
    const ownerId = await requireUserId(request)
    const { worldId, claimId } = request.params as { worldId: string; claimId: string }
    const input = parse(z.object({ confirm: z.literal(true), expected: z.object({ amount: z.number().int().nonnegative(), leaseEndAt: z.number().int().nullable() }).strict() }).strict(), request.body)
    return propertyBusiness.renewProperty(db, worldId, ownerId, claimId, input.expected)
  })
  app.post('/world/:worldId/property-claims/:claimId/open', async request => {
    const ownerId = await requireUserId(request)
    const { worldId, claimId } = request.params as { worldId: string; claimId: string }
    parse(z.object({ confirm: z.literal(true) }), request.body)
    return propertyBusiness.openShop(db, worldId, ownerId, claimId)
  })

  app.get('/world/:worldId/households', async (request) => {
    const ownerId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    return listHouseholds(db, worldId, ownerId)
  })
  app.post('/world/:worldId/households', async (request) => {
    const ownerId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    const input = parse(z.object({ homeId: z.string().min(1), playerId: z.string().min(1), actorId: z.string().min(1) }).strict(), request.body)
    return inviteHousehold(db, { worldId, ownerId, ...input })
  })
  app.post('/world/:worldId/households/:householdId/items', async (request) => {
    const ownerId = await requireUserId(request)
    const { worldId, householdId } = request.params as { worldId: string; householdId: string }
    const input = parse(z.object({ itemKey: z.string().min(1).max(200), quantity: z.number().int().min(1).max(100000), storage: z.enum(['decoration', 'locker']), direction: z.enum(['put', 'take']) }).strict(), request.body)
    return transferHouseholdItem(db, { worldId, ownerId, householdId, ...input })
  })
  app.post('/world/:worldId/households/:householdId/retire', async (request) => {
    const ownerId = await requireUserId(request)
    const { worldId, householdId } = request.params as { worldId: string; householdId: string }
    const input = parse(z.object({ confirm: z.literal(true), expected: z.enum(['pending', 'accepted']) }).strict(), request.body)
    return retireHousehold(db, { worldId, ownerId, householdId, expected: input.expected })
  })

  /** 已注册的世界模板 */
  app.get('/world/templates', async () => {
    return { templates: listWorldTemplates() }
  })

  app.get('/world', async (request) => {
    const userId = await requireUserId(request)
    const worlds = await worldService.listWorlds(db, userId)
    return {
      worlds: worlds.map((row) => ({
        id: row.id,
        ownerId: row.owner_id,
        name: row.name,
        templateId: row.template_id,
        tz: row.tz,
        currency: row.currency,
        createdAt: row.created_at,
      })),
    }
  })

  app.post('/world', { preHandler: rateLimit({ max: 10, windowMs: 60_000 }) }, async (request) => {
    const userId = await requireUserId(request)
    const input = parse(CreateWorldSchema, request.body)
    const user = await one<{ display_name: string }>(db, 'SELECT display_name FROM users WHERE id = ?', [userId])
    const created = await worldService.createWorld(db, {
      ownerId: userId,
      name: input.name,
      templateId: input.templateId,
      userName: user?.display_name ?? '你',
    })
    return { worldId: created.worldId, actorId: created.actorId }
  })

  /** 删城：会话绑定没有外键，解绑和删行放在同一个事务里 */
  app.delete('/world/:worldId', { preHandler: rateLimit({ max: 10, windowMs: 60_000 }) }, async (request) => {
    const userId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    return worldService.deleteWorld(db, { ownerId: userId, worldId })
  })

  app.get('/world/:worldId/clock', async (request) => {
    const userId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    return { clock: await readOwnedClock(db, worldId, userId) }
  })

  app.patch('/world/:worldId/clock', { preHandler: rateLimit({ max: 30, windowMs: 60_000 }) }, async (request) => {
    const userId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    const input = parse(UpdateWorldClockSchema, request.body)
    return { clock: await updateOwnedClock(db, worldId, userId, input) }
  })

  app.get('/world/:worldId/clock/preview', async (request) => {
    const userId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    const input = parse(JumpWorldClockSchema, request.query)
    return { preview: await previewWorldClock(db, worldId, userId, input.hhmm) }
  })

  app.post('/world/:worldId/clock/jump', { preHandler: rateLimit({ max: 30, windowMs: 60_000 }) }, async (request) => {
    const userId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    const input = parse(JumpWorldClockSchema, request.body)
    return { clock: await updateOwnedClock(db, worldId, userId, input) }
  })

  app.get('/world/:worldId/agreements', async (request) => {
    const ownerId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    await worldService.getWorld(db, ownerId, worldId)
    const agreements = await all(db, 'SELECT id, actor_id AS "actorId", kind, text, response, created_at AS "createdAt", updated_at AS "updatedAt" FROM world_relationship_agreements WHERE owner_id = ? AND world_id = ? ORDER BY created_at DESC LIMIT 100', [ownerId, worldId])
    return { agreements }
  })

  app.post('/world/:worldId/agreements', async (request) => {
    const ownerId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    const input = parse(z.object({ actorId: z.string().min(1), kind: z.enum(['ritual', 'preference']), text: z.string().trim().min(1).max(120) }).strict(), request.body)
    await worldService.getWorld(db, ownerId, worldId)
    const id = randomUUID(), now = Date.now()
    const created = await one(db, `INSERT INTO world_relationship_agreements (id, owner_id, world_id, actor_id, kind, text, response, created_at, updated_at) SELECT ?, ?, ?, a.id, ?, ?, 'pending', ?, ? FROM world_actors a WHERE a.id = ? AND a.world_id = ? AND a.owner_id = ? AND a.kind = 'ai' RETURNING id`, [id, ownerId, worldId, input.kind, input.text, now, now, input.actorId, worldId, ownerId])
    if (!created) throw err.notFound('角色不存在')
    return { id }
  })

  app.post('/world/:worldId/agreements/:agreementId/revoke', async (request) => {
    const ownerId = await requireUserId(request)
    const { worldId, agreementId } = request.params as { worldId: string; agreementId: string }
    await worldService.getWorld(db, ownerId, worldId)
    const updated = await one(db, "UPDATE world_relationship_agreements SET response = 'revoked', updated_at = ? WHERE id = ? AND owner_id = ? AND world_id = ? AND response <> 'revoked' RETURNING id", [Date.now(), agreementId, ownerId, worldId])
    if (!updated) throw err.notFound('约定不存在')
    return { ok: true }
  })

  // 个人计划只反映用户自己的确认，不代表任何角色同意或会自动赴约。
  app.get('/world/:worldId/appointments', async (request) => {
    const ownerId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    const clock = await readOwnedClock(db, worldId, ownerId)
    const appointments = await all<{ id: string; title: string; target_at: number; tz: string; status: string; invited_actor_id: string | null; response: string | null; completed_at: number | null }>(db,
      "SELECT id, title, target_at, tz, status, invited_actor_id, response, completed_at FROM world_appointments WHERE owner_id = ? AND world_id = ? AND status <> 'cancelled' ORDER BY target_at", [ownerId, worldId])
    return { appointments: appointments.map((a) => ({ id: a.id, title: a.title, targetAt: a.target_at, tz: a.tz, status: a.status, invitedActorId: a.invited_actor_id, response: a.response, completed: a.completed_at !== null, expired: a.status === 'confirmed' && a.response === 'pending' && a.target_at <= clock.worldNow, due: a.completed_at === null && a.status === 'confirmed' && (a.response === null || a.response === 'accepted') && a.target_at <= clock.worldNow })) }
  })

  app.get('/world/:worldId/appointments/preview', async (request) => {
    const ownerId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    const input = parse(z.object({ hhmm: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }), request.query)
    const clock = await readOwnedClock(db, worldId, ownerId)
    return { targetAt: nextWorldClockOccurrence(clock.tz, clock.worldNow, input.hhmm), worldNow: clock.worldNow, tz: clock.tz }
  })

  app.post('/world/:worldId/appointments', async (request) => {
    const ownerId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    const input = parse(z.object({ title: z.string().trim().min(1).max(120), hhmm: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), invitedActorId: z.string().optional(), expectedTargetAt: z.number().int().positive().optional() }), request.body)
    return withTx(db, async (tx) => {
      await lockWorldClock(tx, worldId)
      const world = await one<WorldRow>(tx, 'SELECT * FROM worlds WHERE id = ? AND owner_id = ?', [worldId, ownerId])
      if (!world) throw err.notFound('世界不存在')
      const clock = snapshotWorldClock(world)
      if (input.invitedActorId && !await one(tx, "SELECT id FROM world_actors WHERE id = ? AND owner_id = ? AND world_id = ? AND kind = 'ai'", [input.invitedActorId, ownerId, worldId])) throw err.notFound('角色不存在')
      const id = randomUUID()
      const targetAt = nextWorldClockOccurrence(clock.tz, clock.worldNow, input.hhmm)
      if (input.expectedTargetAt !== undefined && input.expectedTargetAt !== targetAt) throw err.conflict('世界时间已变化，请重新预览后再保存')
      await run(tx, 'INSERT INTO world_appointments (id, owner_id, world_id, title, target_at, tz, status, created_at, invited_actor_id, response) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [id, ownerId, worldId, input.title, targetAt, clock.tz, 'draft', Date.now(), input.invitedActorId ?? null, input.invitedActorId ? 'pending' : null])
      return { id, targetAt, tz: clock.tz, status: 'draft' }
    })
  })

  app.patch('/world/:worldId/appointments/:appointmentId', async (request) => {
    const ownerId = await requireUserId(request)
    const { worldId, appointmentId } = request.params as { worldId: string; appointmentId: string }
    const input = parse(z.object({ hhmm: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), expectedTargetAt: z.number().int().positive().optional() }).strict(), request.body)
    return withTx(db, async (tx) => {
      await lockWorldClock(tx, worldId)
      const world = await one<WorldRow>(tx, 'SELECT * FROM worlds WHERE id = ? AND owner_id = ?', [worldId, ownerId])
      if (!world) throw err.notFound('世界不存在')
      const clock = snapshotWorldClock(world)
      const targetAt = nextWorldClockOccurrence(clock.tz, clock.worldNow, input.hhmm)
      if (input.expectedTargetAt !== undefined && input.expectedTargetAt !== targetAt) throw err.conflict('世界时间已变化，请重新预览后再保存')
      const updated = await one<{ id: string }>(tx, `UPDATE world_appointments SET id = ?, target_at = ?, tz = ?, status = 'draft', response = CASE WHEN invited_actor_id IS NULL THEN NULL ELSE 'pending' END WHERE id = ? AND owner_id = ? AND world_id = ? AND status <> 'cancelled' AND completed_at IS NULL RETURNING id`, [randomUUID(), targetAt, clock.tz, appointmentId, ownerId, worldId])
      if (!updated) throw err.notFound('计划不存在或状态已变更')
      // 重新发出新的邀约 ID；旧对话回合不能接受已改时的邀约。
      return { ok: true, id: updated.id }
    })
  })

  app.post('/world/:worldId/appointments/:appointmentId/complete', async (request) => {
    const ownerId = await requireUserId(request)
    const { worldId, appointmentId } = request.params as { worldId: string; appointmentId: string }
    await readOwnedClock(db, worldId, ownerId)
    const updated = await one(db, "UPDATE world_appointments SET completed_at = ? WHERE id = ? AND owner_id = ? AND world_id = ? AND status = 'confirmed' AND completed_at IS NULL AND (response IS NULL OR response = 'accepted') RETURNING id", [Date.now(), appointmentId, ownerId, worldId])
    if (!updated) throw err.notFound('计划不存在或状态已变更')
    return { ok: true }
  })

  for (const action of ['confirm', 'cancel'] as const) {
    app.post(`/world/:worldId/appointments/:appointmentId/${action}`, async (request) => {
      const ownerId = await requireUserId(request)
      const { worldId, appointmentId } = request.params as { worldId: string; appointmentId: string }
      await readOwnedClock(db, worldId, ownerId)
      const updated = await one(db, `UPDATE world_appointments SET status = ? WHERE id = ? AND owner_id = ? AND world_id = ? AND completed_at IS NULL AND status ${action === 'confirm' ? "= 'draft'" : "<> 'cancelled'"} RETURNING id`, [action === 'confirm' ? 'confirmed' : 'cancelled', appointmentId, ownerId, worldId])
      if (!updated) throw err.notFound('计划不存在或状态已变更')
      return { ok: true }
    })
  }

  app.get('/world/:worldId', async (request) => {
    const userId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    return { map: await worldService.getMapView(db, { ownerId: userId, worldId }) }
  })

  /** Only a server-generated failure receipt in the caller's bound world can request options. */
  app.get('/world/:worldId/action-receipts/:messageId/options', async (request) => {
    const userId = await requireUserId(request)
    const { worldId, messageId } = request.params as { worldId: string; messageId: string }
    return readReceiptOptions(db, { userId, worldId, messageId })
  })

  app.patch('/world/:worldId/actors/:actorId/housing', async (request) => {
    const ownerId = await requireUserId(request)
    const { worldId, actorId } = request.params as { worldId: string; actorId: string }
    await worldService.getWorld(db, ownerId, worldId)
    const input = parse(z.object({
      homeLocationId: z.string().min(1).nullable(),
      tenure: z.enum(['rented', 'owned']).nullable(),
      rent: z.number().int().min(0).max(2147483647).nullable(),
      rentPeriod: z.literal('monthly').nullable(),
    }).strict().refine((v) => v.homeLocationId !== null || (v.tenure === null && v.rent === null && v.rentPeriod === null))
      .refine((v) => v.tenure === 'rented' ? v.rent !== null && v.rentPeriod === 'monthly' : v.rent === null && v.rentPeriod === null), request.body)
    const actor = await repo.findActor(db, actorId)
    if (!actor || actor.world_id !== worldId) throw err.notFound('人物不存在')
    if (input.homeLocationId) {
      const location = await repo.findLocation(db, input.homeLocationId)
      if (!location || location.world_id !== worldId || location.kind !== 'home') throw err.validation('住所必须是本世界的居住地点')
    }
    await repo.updateActorHousing(db, actorId, worldId, input)
    return { ok: true }
  })

  /** @ 候选：同地点的人排前面，并标出是否在场 */
  app.get('/world/:worldId/mentions', async (request) => {
    const userId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    const query = parse(MentionQuerySchema, request.query)
    const world = await worldService.getWorld(db, userId, worldId)
    const selfActor = await repo.findActorByUser(db, world.id, userId)
    const actorId = query.actorId ?? selfActor?.id
    if (!actorId) return { candidates: [] }

    const candidates = await worldService.listMentionCandidates(db, { ownerId: userId, worldId, actorId })
    const keyword = query.keyword?.toLowerCase()
    return {
      candidates: keyword
        ? candidates.filter(
            (row) => row.name.toLowerCase().includes(keyword) || row.role.toLowerCase().includes(keyword),
          )
        : candidates,
    }
  })

  app.post('/world/:worldId/inventory/actions', async (request) => {
    const ownerId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    const input = parse(z.object({ itemKey: z.string().min(1).max(200), quantity: z.number().int().min(1).max(100000), action: z.enum(['consume', 'give']), targetActorId: z.string().min(1).max(200).optional(), note: z.string().max(120).optional(), clientNonce: z.string().min(1).max(200) }), request.body)
    return worldService.actOnInventory(db, { worldId, ownerId, ...input })
  })

  app.get('/world/:worldId/inventory', async (request) => {
    const userId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    const query = parse(WorldQuerySchema, request.query)
    const world = await worldService.getWorld(db, userId, worldId)
    const actorId = query.actorId ?? (await repo.findActorByUser(db, world.id, userId))?.id
    if (!actorId) return { items: [] }
    return { items: await worldService.listInventory(db, actorId) }
  })

  app.get('/world/:worldId/transactions', async (request) => {
    const userId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    const query = parse(WorldQuerySchema, request.query)
    const world = await worldService.getWorld(db, userId, worldId)
    const actorId = query.actorId ?? (await repo.findActorByUser(db, world.id, userId))?.id
    if (!actorId) return { transactions: [] }
    return { transactions: await worldService.listTransactions(db, actorId, 30) }
  })

  /**
   * Agent 造城：一句描述换一份完整定义。
   * 只返回草稿，不落库——用户看过了再确认，避免模型编坏了留下一个烂城市。
   */
  app.post(
    '/world/generate',
    // 造城是重操作，但改描述重来很常见，4 次/分钟太紧会把人卡在试错中间
    { preHandler: rateLimit({ max: 10, windowMs: 60_000 }) },
    async (request) => {
      const userId = await requireUserId(request)
      const input = parse(GenerateWorldSchema, request.body)
      return worldGenerator.generateWorldDraft(db, {
        ownerId: userId,
        prompt: input.prompt,
        name: input.name,
        tz: input.tz,
      })
    },
  )

  /** 整份定义：编辑页读它，保存时原样写回去 */
  app.get('/world/:worldId/definition', async (request) => {
    const userId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    const world = await worldService.getWorld(db, userId, worldId)
    return withTx(db, async (tx) => {
      await lockWorldDefinition(tx, world.id)
      const row = await one<{ definition_revision: number }>(tx, 'SELECT definition_revision FROM worlds WHERE id = ? AND owner_id = ?', [world.id, userId])
      if (!row) throw err.notFound('世界不存在')
      return { definition: await worldService.loadDefinition(tx, userId, world.id), revision: row.definition_revision }
    })
  })

  /**
   * 保存整份定义：有 id 的更新、没 id 的新增、库里多出来的删除。
   * 校验与删除保护都在服务端，前端的即时提示只是提前量。
   */
  app.put(
    '/world/:worldId/definition',
    { preHandler: rateLimit({ max: 30, windowMs: 60_000 }) },
    async (request, reply) => {
      const userId = await requireUserId(request)
      const { worldId } = request.params as { worldId: string }
      const definition = parse(WorldDefinitionSchema, request.body)
      const world = await worldService.getWorld(db, userId, worldId)
      const rawRevision = request.headers['x-world-revision']
      if (rawRevision !== undefined && (typeof rawRevision !== 'string' || !/^\d+$/.test(rawRevision) || !Number.isSafeInteger(Number(rawRevision)))) {
        return reply.code(400).send({ error: { code: 'VALIDATION', message: '无效的世界定义版本' } })
      }
      const result = await worldService.saveDefinition(db, {
        ownerId: userId,
        worldId: world.id,
        definition,
        ...(rawRevision !== undefined ? { expectedRevision: Number(rawRevision) } : {}),
      })
      if (!result.ok) {
        const errors = result.errors
        // 前端既要逐条原因，也要一个能直接显示的一句话；顺手补成标准错误信封
        return reply.code(result.conflict ? 409 : 400).send({
          ok: false,
          errors,
          error: { code: result.conflict ? 'CONFLICT' : 'VALIDATION', message: errors.join('；'), details: errors },
        })
      }
      return result
    },
  )

  /** 造城确认：把预览里改过的定义整份落库 */
  app.post(
    '/world/definition',
    { preHandler: rateLimit({ max: 6, windowMs: 60_000 }) },
    async (request) => {
      const userId = await requireUserId(request)
      const input = parse(CreateWorldFromDefinitionSchema, request.body)
      return worldService.createWorldFromDefinition(db, { ownerId: userId, definition: input.definition })
    },
  )

  /** 招聘板：岗位、薪资、时段与还招几个人 */
  app.get('/world/:worldId/jobs', async (request) => {
    const userId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    const world = await worldService.getWorld(db, userId, worldId)
    return { jobs: await worldService.listJobViews(db, world.id) }
  })

  /** 应聘：录用规则在服务端，不在聊天文本里 */
  app.post(
    '/world/:worldId/jobs/:jobId/apply',
    { preHandler: rateLimit({ max: 10, windowMs: 60_000 }) },
    async (request) => {
      const userId = await requireUserId(request)
      const { worldId, jobId } = request.params as { worldId: string; jobId: string }
      const world = await worldService.getWorld(db, userId, worldId)
      const input = parse(ApplyJobSchema, request.body ?? {})
      // 不指定 actorId 就是用户自己去；指定了必须是这个人的角色
      const actorId = input.actorId ?? (await repo.findActorByUser(db, world.id, userId))?.id
      if (!actorId) throw err.validation('你在这个世界还没有身份')
      const actor = await repo.findActor(db, actorId)
      if (!actor || actor.world_id !== world.id || actor.owner_id !== userId) {
        throw err.notFound('这个人物不在你的世界里')
      }
      return {
        result: await worldService.hireActor(db, { worldId: world.id, ownerId: userId, actorId, jobId }),
      }
    },
  )

  /** 某个人的排班表与最近的当班记录 */
  app.get('/world/:worldId/schedule', async (request) => {
    const userId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    const query = parse(WorldQuerySchema, request.query)
    const world = await worldService.getWorld(db, userId, worldId)
    const actorId = query.actorId ?? (await repo.findActorByUser(db, world.id, userId))?.id
    if (!actorId) return { schedule: [], sessions: [] }
    const [schedule, sessions] = await Promise.all([
      worldService.workSchedule(db, world.id, actorId),
      repo.listSessionsOfActor(db, actorId, 10),
    ])
    return {
      schedule,
      sessions: sessions.map((row) => ({
        id: row.id,
        dayKey: row.day_key,
        startedAt: row.started_at,
        endedAt: row.ended_at,
        minutes: row.minutes,
        wage: row.wage,
        status: row.status,
      })),
    }
  })

  /** 界面上的直接购买；聊天里的购买走 world-tools，两条路都落到同一个事务 */
  app.post(
    '/world/:worldId/purchase',
    { preHandler: rateLimit({ max: 20, windowMs: 60_000 }) },
    async (request) => {
      const userId = await requireUserId(request)
      const { worldId } = request.params as { worldId: string }
      const input = parse(PurchaseSchema, request.body)
      const world = await worldService.getWorld(db, userId, worldId)
      const buyer = await repo.findActorByUser(db, world.id, userId)
      if (!buyer) throw err.validation('你在这个世界还没有身份')

      const result = await worldService.purchaseProduct(db, {
        worldId: world.id,
        buyerActorId: buyer.id,
        businessId: input.businessId,
        productId: input.productId,
        productName: input.productName,
        quantity: input.quantity,
        expectedUnitPrice: input.expectedUnitPrice,
        requiredLocationId: input.requiredLocationId,
        idempotencyKey: `ui:${world.id}:${buyer.id}:${input.clientNonce}`,
      })
      return { result }
    },
  )

  app.post('/world/:worldId/move', { preHandler: rateLimit({ max: 30, windowMs: 60_000 }) }, async (request) => {
    const userId = await requireUserId(request)
    const { worldId } = request.params as { worldId: string }
    const input = parse(MoveSchema, request.body)
    const world = await worldService.getWorld(db, userId, worldId)
    const targetActorId = input.actorId ?? (await repo.findActorByUser(db, world.id, userId))?.id
    if (!targetActorId) throw err.validation('你在这个世界还没有身份')

    let locationId = input.locationId
    if (!locationId) {
      const locations = await repo.listLocations(db, world.id)
      const wanted = input.locationName ?? ''
      const found =
        locations.find((row) => row.name === wanted) ??
        locations.find((row) => row.name.includes(wanted) || row.loc_key === wanted)
      if (!found) throw err.notFound('地点不存在')
      locationId = found.id
    }

    const moved = await worldService.moveActor(db, {
      worldId: world.id,
      ownerId: userId,
      actorId: targetActorId,
      locationId,
    })
    return { locationName: moved.locationName }
  })

  /** 把会话接入（或切到）一个 World */
  app.post('/ai/sessions/:conversationId/world', async (request) => {
    const userId = await requireUserId(request)
    const { conversationId } = request.params as { conversationId: string }
    const input = parse(BindWorldSchema, request.body)

    const conversation = await one<{ ai_owner_user_id: string | null; ai_persona_id: string | null }>(
      db,
      'SELECT ai_owner_user_id, ai_persona_id FROM conversations WHERE id = ?',
      [conversationId],
    )
    if (!conversation || conversation.ai_owner_user_id !== userId) throw err.notFound('会话不存在')
    const session = await aiRepo.findSession(db, conversationId)
    const personaId = session?.persona_id ?? conversation.ai_persona_id
    if (!personaId) throw err.validation('这个会话没有 AI 角色')
    const persona = await aiRepo.findPersona(db, personaId)

    const bound = await worldService.bindConversationWorld(db, {
      conversationId,
      ownerId: userId,
      worldId: input.worldId,
      personaId,
      personaName: persona?.name ?? '角色',
    })
    return { worldId: bound.worldId, actorId: bound.actorId }
  })

  app.delete('/ai/sessions/:conversationId/world', async (request) => {
    const userId = await requireUserId(request)
    const { conversationId } = request.params as { conversationId: string }
    const conversation = await one<{ ai_owner_user_id: string | null }>(
      db,
      'SELECT ai_owner_user_id FROM conversations WHERE id = ?',
      [conversationId],
    )
    if (!conversation || conversation.ai_owner_user_id !== userId) throw err.notFound('会话不存在')
    await worldService.unbindConversationWorld(db, conversationId)
    return { ok: true }
  })

  app.get('/ai/sessions/:conversationId/world/scene', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const userId = await requireUserId(request)
    const { conversationId } = request.params as { conversationId: string }
    return { scene: await readWorldChatScene(db, conversationId, userId) }
  })

  /** 会话当前接入的 World（没有就是 null，客户端据此显示「接入城市」入口） */
  app.get('/ai/sessions/:conversationId/world', async (request) => {
    const userId = await requireUserId(request)
    const { conversationId } = request.params as { conversationId: string }
    const conversation = await one<{ ai_owner_user_id: string | null }>(
      db,
      'SELECT ai_owner_user_id FROM conversations WHERE id = ?',
      [conversationId],
    )
    if (!conversation || conversation.ai_owner_user_id !== userId) throw err.notFound('会话不存在')
    const session = await aiRepo.findSession(db, conversationId)
    if (!session?.world_id) return { world: null, actorId: null }
    const world = await repo.findWorld(db, session.world_id)
    return {
      world: world
        ? {
            id: world.id,
            ownerId: world.owner_id,
            name: world.name,
            templateId: world.template_id,
            tz: world.tz,
            currency: world.currency,
            createdAt: world.created_at,
          }
        : null,
      actorId: session.actor_id,
    }
  })
}
