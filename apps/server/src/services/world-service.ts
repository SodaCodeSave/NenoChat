import { lockWorldDefinition } from './world-definition-lock'
import { compactClaimBusinessKey } from './world-property-business'
import { savePropertyTerms } from './world-property-terms'
import {
  AI_CONTEXT_BUDGET,
  DEFAULT_WORLD_TEMPLATE_ID,
  NPC_SALE_SLOT_MINUTES,
  businessMinutes,
  clampNeed,
  costOf,
  defaultRentFor,
  estimateBusinessDay,
  clampToWindow,
  decideNeedAction,
  findWorldTemplate,
  formatWeekdays,
  initialNeedState,
  detectMoveTarget,
  detectPurchaseIntent,
  isOpenAt,
  layoutIssues,
  minuteToHm,
  NEED_THRESHOLD,
  pickMealProduct,
  isShiftActive,
  parseWeekdays,
  pickRoutine,
  planDefaultRoutine,
  renderOpenHours,
  renderShift,
  renderWorldAtlas,
  renderWorldContext,
  shiftProgress,
  tickNeeds,
  ulid,
  validateWorldDefinition,
  wageFor,
  worldClock,
  type WorldAtlasPerson,
  type WorldAtlasPlace,
  type WorldAtlasShop,
  type WorldBusinessView,
  type WorldContextInput,
  type WorldDefinition,
  type WorldInventoryItemView,
  type WorldMapView,
  type Message,
  type NeedState,
  type WorldPresentActor,
  type WorldProductView,
  type WorldTransactionView,
  type WorldWalletView,
} from '@nenochat/shared'
import { createHash } from 'node:crypto'
import { snapshotWorldClock } from './world-clock'
import type { DB } from '../db'
import { all, one, run } from '../db'
import { withTx } from '../db/tx'
import * as repo from '../db/repo/world'
import * as memoryRepo from '../db/repo/memory'
import { DEFAULT_WORLD_BEHAVIOR, readWorldBehavior, type WorldBehavior } from '../db/repo/settings'
import { err } from '../util/errors'
import { now } from '../util/clock'
import { emitMessageCreated } from '../ws/emitter'
import { appendSystemMessage } from './message-service'
import { detectCompletedHomeReturn } from './world-return-intent'
import { clockOf, lockWorldClock, needsNow } from './world-clock'

/**
 * World 服务：聊天优先世界模拟的唯一写入入口。
 * 所有客观状态（位置 / 钱包 / 库存 / 库存 / 事件）只在这里改，
 * 模型只能通过 world-tools 调用，不得在文本里伪造结果。
 */

const DEFAULT_BALANCE = 300

/** 首版只有一个模板，起始余额与模板对齐 */
function startingBalance(templateId: string): number {
  return findWorldTemplate(templateId)?.startingBalance ?? DEFAULT_BALANCE
}

/* ------------------------------- 建房 ------------------------------- */

export async function createWorld(
  db: DB,
  input: { ownerId: string; name?: string; templateId?: string; userName?: string },
): Promise<{ worldId: string; actorId: string }> {
  const templateId = input.templateId ?? DEFAULT_WORLD_TEMPLATE_ID
  const template = findWorldTemplate(templateId)
  if (!template) throw err.validation('未知的世界模板')

  const name = input.name?.trim() || template.name
  const ts = now()

  return withTx(db, async (tx) => {
    const worldId = ulid()
    await repo.insertWorld(tx, {
      id: worldId,
      owner_id: input.ownerId,
      name,
      template_id: template.id,
      tz: template.tz,
      currency: '金币',
      created_at: ts,
      updated_at: ts,
    })

    const locationIdOf = new Map<string, string>()
    for (const location of template.locations) {
      const id = ulid()
      locationIdOf.set(location.key, id)
      await repo.insertLocation(tx, {
        id,
        world_id: worldId,
        loc_key: location.key,
        name: location.name,
        kind: location.kind,
        description: location.description,
        x: location.x,
        y: location.y,
        w: location.w,
        h: location.h,
      })
    }

    for (const business of template.businesses) {
      const businessId = ulid()
      await repo.insertBusiness(tx, {
        id: businessId,
        world_id: worldId,
        location_id: locationIdOf.get(business.locationKey) ?? '',
        biz_key: business.key,
        name: business.name,
        kind: business.kind,
        description: business.description,
        open_minute: business.openMinute,
        close_minute: business.closeMinute,
        owner_actor_id: null,
        balance: 0,
        rent: business.rent,
      })

      for (const product of business.products) {
        await repo.insertProduct(tx, {
          id: ulid(),
          world_id: worldId,
          business_id: businessId,
          prod_key: product.key,
          name: product.name,
          kind: product.kind,
          price: product.price,
          cost: costOf(product.price),
          stock: product.stock,
          restock_to: product.stock,
          on_sale: 1,
        })
      }

      // 岗位先落库：价格与薪资同属数据，不能由模型现编
      for (const job of business.jobs) {
        await repo.insertJob(tx, {
          id: ulid(),
          world_id: worldId,
          business_id: businessId,
          job_key: job.key,
          title: job.title,
          description: job.description,
          hourly_wage: job.hourlyWage,
          weekdays: formatWeekdays(job.weekdays),
          start_minute: job.startMinute,
          end_minute: job.endMinute,
          openings: job.openings,
          active: 1,
          created_at: ts,
        })
      }

      // 店员 NPC：人设与运行态分开落表，位置就在自己的店里
      const actorIdOfStaff = new Map<string, string>()
      let firstStaffActorId: string | null = null
      for (const npc of business.staff) {
        const actorId = ulid()
        firstStaffActorId ??= actorId
        await repo.insertActor(tx, {
          id: actorId,
          world_id: worldId,
          owner_id: input.ownerId,
          kind: 'npc',
          name: npc.name,
          user_id: null,
          persona_id: null,
          location_id: locationIdOf.get(business.locationKey) ?? null,
          activity: `在${business.name}当班`,
          activity_kind: 'working',
          job_business_id: businessId,
          job_title: npc.title,
          created_at: ts,
          updated_at: ts,
        })
        await repo.insertNpc(tx, {
          actor_id: actorId,
          world_id: worldId,
          title: npc.title,
          speech_style: npc.speechStyle,
          bio: npc.bio,
          business_id: businessId,
        })
        await repo.insertWallet(tx, {
          actor_id: actorId,
          world_id: worldId,
          balance: 0,
          total_income: 0,
          total_expense: 0,
          updated_at: ts,
        })
        actorIdOfStaff.set(npc.key, actorId)
      }

      // 模板里的固定员工按岗位排班，世界一建起来作息就是确定的那一份
      for (const job of business.jobs) {
        const staffActorId = job.staffKey ? actorIdOfStaff.get(job.staffKey) : undefined
        if (!staffActorId) continue
        await repo.insertShift(tx, {
          id: ulid(),
          world_id: worldId,
          actor_id: staffActorId,
          business_id: businessId,
          job_id: null,
          job_title: job.title,
          weekdays: formatWeekdays(job.weekdays),
          start_minute: job.startMinute,
          end_minute: job.endMinute,
          hourly_wage: job.hourlyWage,
          active: 1,
          created_at: ts,
        })
      }

      // 店里第一个店员就是经营者：顾客付的钱进他的钱包，商店才有收入可查
      if (firstStaffActorId) await repo.setBusinessOwner(tx, businessId, firstStaffActorId)
    }

    const self = await ensureUserActorInTx(tx, {
      worldId,
      ownerId: input.ownerId,
      userId: input.ownerId,
      name: input.userName?.trim() || '你',
      balance: startingBalance(template.id),
    })

    return { worldId, actorId: self.id }
  })
}

/* ----------------------------- Actor ----------------------------- */

interface EnsureActorContext {
  worldId: string
  ownerId: string
  userId: string
  name: string
  balance: number
}

async function ensureUserActorInTx(tx: DB, input: EnsureActorContext): Promise<repo.ActorRow> {
  const existing = await repo.findActorByUser(tx, input.worldId, input.userId)
  if (existing) return existing

  const ts = now()
  const actorId = ulid()
  await repo.insertActor(tx, {
    id: actorId,
    world_id: input.worldId,
    owner_id: input.ownerId,
    kind: 'user',
    name: input.name,
    user_id: input.userId,
    persona_id: null,
    location_id: null,
    activity: '刚到这个小镇',
    activity_kind: 'idle',
    job_business_id: null,
    job_title: '',
    created_at: ts,
    updated_at: ts,
  })
  await repo.insertWallet(tx, {
    actor_id: actorId,
    world_id: input.worldId,
    balance: input.balance,
    total_income: 0,
    total_expense: 0,
    updated_at: ts,
  })
  await repo.touchWorld(tx, input.worldId, ts)
  const created = await repo.findActor(tx, actorId)
  if (!created) throw err.internal('创建用户 Actor 失败')
  return created
}

/** 老 World 或缺行的 World 也补建用户 Actor，保证每个 World 都有用户身份 */
export async function ensureUserActor(
  db: DB,
  input: { worldId: string; ownerId: string; userId: string; name: string },
): Promise<string> {
  const world = await repo.findWorld(db, input.worldId)
  if (!world) throw err.notFound('世界不存在')
  const existing = await repo.findActorByUser(db, input.worldId, input.userId)
  if (existing) return existing.id
  const actor = await withTx(db, (tx) =>
    ensureUserActorInTx(tx, { ...input, balance: startingBalance(world.template_id) }),
  )
  return actor.id
}

/** 把一个 AI 角色接入 World：已有则复用，没有就建运行态 Actor */
export async function ensurePersonaActor(
  db: DB,
  input: { worldId: string; ownerId: string; personaId: string; name: string; homeLocationId?: string | null },
): Promise<string> {
  const world = await repo.findWorld(db, input.worldId)
  if (!world) throw err.notFound('世界不存在')
  const existing = await repo.findActorByPersona(db, input.worldId, input.personaId)
  if (existing) return existing.id

  // 没有家的角色不会出现在地图上，也永远不会自己走动：接进来就先给个落脚点
  const homeLocationId = input.homeLocationId ?? (await defaultHomeLocationId(db, world.id))

  const ts = now()
  const actorId = ulid()
  await withTx(db, async (tx) => {
    await repo.insertActor(tx, {
      id: actorId,
      world_id: input.worldId,
      owner_id: input.ownerId,
      kind: 'ai',
      name: input.name,
      user_id: null,
      persona_id: input.personaId,
      location_id: homeLocationId,
      activity: homeLocationId ? '刚搬来小镇' : '刚搬来小镇，还没找到落脚的地方',
      activity_kind: 'idle',
      job_business_id: null,
      job_title: '',
      created_at: ts,
      updated_at: ts,
    })
    if (homeLocationId) await repo.setActorHome(tx, actorId, homeLocationId, ts)
    await repo.insertWallet(tx, {
      actor_id: actorId,
      world_id: input.worldId,
      balance: 0,
      total_income: 0,
      total_expense: 0,
      updated_at: ts,
    })
    // 刚搬来的人不该一落地就饿，起点给饱一点
    await saveNeedState(tx, actorId, initialNeedState(needsNow(world, ts)))
    await repo.touchWorld(tx, input.worldId, ts)
  })
  // 作息在接入时就排好：等到下一次对齐才生成，新角色会先在地图上消失一段时间
  await ensureRoutinePlan(db, { worldId: input.worldId, actorId }).catch(() => [])
  return actorId
}

/* --------------------------- 会话接入 --------------------------- */

/** 会话接入 World：同一角色在同一个 World 里共用一个 Actor */
export async function bindConversationWorld(
  db: DB,
  input: { conversationId: string; ownerId: string; worldId: string; personaId: string; personaName: string },
): Promise<{ worldId: string; actorId: string }> {
  const world = await repo.findWorld(db, input.worldId)
  if (!world || world.owner_id !== input.ownerId) throw err.notFound('世界不存在')
  const actorId = await ensurePersonaActor(db, {
    worldId: input.worldId,
    ownerId: input.ownerId,
    personaId: input.personaId,
    name: input.personaName,
  })
  await ensureUserActor(db, {
    worldId: input.worldId,
    ownerId: input.ownerId,
    userId: input.ownerId,
    name: '你',
  })
  await withTx(db, (tx) =>
    run(tx, 'UPDATE ai_sessions SET world_id = ?, actor_id = ? WHERE conversation_id = ?', [
      input.worldId,
      actorId,
      input.conversationId,
    ]),
  )
  return { worldId: input.worldId, actorId }
}

export async function unbindConversationWorld(db: DB, conversationId: string): Promise<void> {
  await withTx(db, (tx) =>
    run(tx, 'UPDATE ai_sessions SET world_id = NULL, actor_id = NULL WHERE conversation_id = ?', [
      conversationId,
    ]),
  )
}

/* ------------------------------ 读取 ------------------------------ */

export async function getWorld(db: DB, ownerId: string, worldId: string): Promise<repo.WorldRow> {
  const world = await repo.findWorld(db, worldId)
  if (!world || world.owner_id !== ownerId) throw err.notFound('世界不存在')
  return world
}

export function listWorlds(db: DB, ownerId: string): Promise<repo.WorldRow[]> {
  return repo.listWorlds(db, ownerId)
}

export { clockOf } from './world-clock'

function productView(row: repo.ProductRow): WorldProductView {
  return {
    id: row.id,
    key: row.prod_key,
    name: row.name,
    kind: row.kind,
    price: row.price,
    stock: row.stock,
    onSale: row.on_sale === 1,
    soldOut: row.stock !== null && row.stock <= 0,
  }
}

export async function walletView(db: DB, actorId: string, minutes: number): Promise<WorldWalletView | null> {
  const wallet = await repo.findWallet(db, actorId)
  if (!wallet) return null
  const since = now() - minutes * 60_000
  const todayIncome = await repo.sumIncomeSince(db, actorId, since)
  return {
    balance: wallet.balance,
    totalIncome: wallet.total_income,
    totalExpense: wallet.total_expense,
    todayIncome,
  }
}

/** 地图视图：地点 + 商店 + 人物一次取完，客户端不做二次请求 */
export async function getMapView(
  db: DB,
  input: { ownerId: string; worldId: string; viewerActorId?: string | null },
): Promise<WorldMapView> {
  const initial = await getWorld(db, input.ownerId, input.worldId)
  // 先对齐班次：到点该到岗的到岗、该下班的封账，地图读到的是对齐后的状态
  await reconcileWorld(db, initial.id).catch(() => 0)
  const world = await getWorld(db, input.ownerId, initial.id)
  const clock = clockOf(world)

  const [locations, businesses, products, actors, npcs, selfActor, events, shifts, openSessions] = await Promise.all([
    repo.listLocations(db, world.id),
    repo.listBusinesses(db, world.id),
    repo.listWorldProducts(db, world.id),
    repo.listMapActors(db, world.id, input.ownerId),
    repo.listNpcs(db, world.id),
    repo.findActorByUser(db, world.id, input.ownerId),
    repo.listWorldEvents(db, world.id, 8),
    repo.listActiveShifts(db, world.id),
    repo.listOpenSessions(db, world.id),
  ])

  const locationName = new Map(locations.map((row) => [row.id, row.name]))
  const npcOf = new Map(npcs.map((row) => [row.actor_id, row]))
  const businessName = new Map(businesses.map((row) => [row.id, row.name]))
  const shiftById = new Map(shifts.map((shift) => [shift.id, shift]))
  const locationByBusiness = new Map(businesses.map((business) => [business.id, business.location_id]))
  const shiftEnds = new Map<string, { locationId: string; endMinute: number }>()
  for (const session of openSessions) {
    const shift = shiftById.get(session.shift_id)
    const locationId = locationByBusiness.get(session.business_id)
    if (!shift || !locationId || session.day_key !== clock.dayKey || !isShiftActive({
      weekdays: parseWeekdays(shift.weekdays),
      startMinute: shift.start_minute,
      endMinute: shift.end_minute,
    }, clock.weekday, clock.minutes)) continue
    const current = shiftEnds.get(session.actor_id)
    if (!current || current.endMinute < shift.end_minute) {
      shiftEnds.set(session.actor_id, { locationId, endMinute: shift.end_minute })
    }
  }
  const selfActorId = input.viewerActorId ?? selfActor?.id ?? null

  const lastPurchaseByShop = new Map((selfActor && selfActor.id === selfActorId
    ? await all<{ business_id: string; product_id: string | null }>(db,
      "SELECT DISTINCT ON (t.business_id) t.business_id, t.product_id FROM world_transactions t LEFT JOIN world_products p ON p.id = t.product_id WHERE t.world_id = ? AND t.actor_id = ? AND t.kind = 'purchase' AND t.business_id IS NOT NULL AND (p.id IS NULL OR p.business_id = t.business_id) ORDER BY t.business_id, t.created_at DESC, t.id DESC", [world.id, selfActor.id])
    : []).map((row) => [row.business_id, row.product_id]))
  const businessViews: WorldBusinessView[] = businesses.map((row) => ({
    id: row.id,
    key: row.biz_key,
    name: row.name,
    kind: row.kind,
    description: row.description,
    locationId: row.location_id,
    openMinute: row.open_minute,
    closeMinute: row.close_minute,
    open: isOpenAt(row.open_minute, row.close_minute, clock.minutes),
    lastPurchaseProductId: lastPurchaseByShop.get(row.id) ?? null,
    products: products.filter((product) => product.business_id === row.id).map(productView),
  }))

  const wallet = selfActorId ? await walletView(db, selfActorId, worldClock(world.tz, now()).minutes) : null

  return {
    world: {
      id: world.id,
      ownerId: world.owner_id,
      name: world.name,
      templateId: world.template_id,
      tz: world.tz,
      currency: world.currency,
      createdAt: world.created_at,
    },
    clock: {
      dayKey: clock.dayKey,
      hhmm: clock.hhmm,
      weekdayName: clock.weekdayName,
      label: clock.label,
    },
    locations: locations.map((row) => ({
      id: row.id,
      key: row.loc_key,
      name: row.name,
      kind: row.kind as 'business' | 'public' | 'home',
      description: row.description,
      x: row.x,
      y: row.y,
      w: row.w,
      h: row.h,
    })),
    businesses: businessViews,
    actors: actors.map((row) => {
      const shift = shiftEnds.get(row.id)
      return {
        id: row.id,
        worldId: row.world_id,
        kind: row.kind as 'user' | 'ai' | 'npc',
        name: row.name,
        avatarUrl: row.avatar_url,
        role: npcOf.get(row.id)?.title || (row.kind === 'ai' ? 'AI 角色' : '居民'),
        locationId: row.location_id,
        locationName: row.location_id ? (locationName.get(row.location_id) ?? null) : null,
        activity: row.activity,
        activityKind: row.activity_kind,
        shiftEndsAt: shift && row.activity_kind === 'working' && shift.locationId === row.location_id
          ? minuteToHm(shift.endMinute) : null,
        jobTitle: row.job_title,
        jobBusinessName: row.job_business_id ? (businessName.get(row.job_business_id) ?? null) : null,
        homeLocationId: row.home_location_id ?? null,
        homeLocationName: row.home_location_id ? (locationName.get(row.home_location_id) ?? null) : null,
        housingTenure: (row.housing_tenure as 'rented' | 'owned' | null) ?? null,
        housingRent: row.housing_rent ?? null,
        housingRentPeriod: (row.housing_rent_period as 'monthly' | null) ?? null,
        isSelf: row.id === selfActorId,
      }
    }),
    selfActorId,
    wallet,
    recentEvents: events.map((row) => ({
      id: row.id,
      kind: row.kind,
      summary: row.summary,
      actorName: actors.find((actor) => actor.id === row.actor_id)?.name ?? null,
      locationId: (row.kind === 'roam' || row.kind === 'commute') && row.location_id && locationName.has(row.location_id)
        ? row.location_id : null,
      createdAt: row.created_at,
    })),
  }
}

/* ------------------------------ 事件 ------------------------------ */

async function recordEvent(
  tx: DB,
  input: {
    worldId: string
    kind: string
    actorId?: string | null
    locationId?: string | null
    businessId?: string | null
    summary: string
    payload?: unknown
    witnessActorIds?: string[]
    /** 只是听见、不在事件中心的人：写 heard 通道，与亲历区分开 */
    heardActorIds?: string[]
    ts?: number
  },
): Promise<string> {
  const eventId = ulid()
  await repo.insertEvent(tx, {
    id: eventId,
    world_id: input.worldId,
    kind: input.kind,
    actor_id: input.actorId ?? null,
    location_id: input.locationId ?? null,
    business_id: input.businessId ?? null,
    summary: input.summary,
    payload: input.payload === undefined ? null : JSON.stringify(input.payload),
    created_at: input.ts ?? now(),
  })
  await repo.addWitnesses(tx, eventId, input.witnessActorIds ?? [])
  if (input.heardActorIds && input.heardActorIds.length > 0) {
    await repo.addWitnesses(tx, eventId, input.heardActorIds, 'heard')
  }
  return eventId
}

/** 同一地点的所有 Actor 都感知得到；远处的人没有 witness 记录，也就不知道 */
async function witnessesAt(db: DB, worldId: string, locationId: string | null): Promise<string[]> {
  if (!locationId) return []
  const actors = await repo.listActorsAtLocation(db, worldId, locationId)
  return actors.map((actor) => actor.id)
}

/* ------------------------------ 情报传播 ------------------------------ */

/** 传闻的保鲜期：一天之内的事还能被提起，再久就没人说了 */
const TALK_WINDOW_MS = 24 * 60 * 60_000
/** 一次上下文里最多带两条传闻，多了会把世界状态挤掉 */
const TALK_CONTEXT_LIMIT = 2
/** 每次转述扫的近处事件条数 */
const TALK_SPREAD_LIMIT = 5

/**
 * 把一轮对话落成事件：当事人按亲历记账，同一地点的其他人按「听见」记账。
 * 只存一句摘要，不存原文——传闻本来就该是转述，而且私聊不该被整段复述出去。
 */
export async function recordWorldTalk(
  db: DB,
  input: {
    ownerId: string
    worldId: string
    /** 对话发生在谁的脚下（通常传用户 Actor） */
    anchorActorId: string
    speakers: Array<{ id: string; name: string }>
    /** 这轮大概在聊什么，取用户那句话的开头即可 */
    topic: string
  },
): Promise<void> {
  const topic = input.topic.replace(/\s+/g, ' ').trim().slice(0, 60)
  if (!topic) return

  const behavior = await readWorldBehavior(db, input.ownerId).catch(() => DEFAULT_WORLD_BEHAVIOR)
  if (!behavior.gossip) return

  const anchor = await repo.findActor(db, input.anchorActorId)
  // 没有地点就没有「这里发生过什么」，传闻无从落地
  if (!anchor?.location_id) return
  const locationId = anchor.location_id
  const location = await repo.findLocation(db, locationId)
  if (!location) return

  const speakers = input.speakers.filter((row) => !!row.id)
  if (speakers.length === 0) return
  const names = speakers.map((row) => row.name).filter(Boolean)
  const summary = `${names.join('、') || '有人'}在${location.name}聊到「${topic}」`

  await withTx(db, async (tx) => {
    const ids = new Set(speakers.map((row) => row.id))
    const room = await witnessesAt(tx, input.worldId, locationId)
    await recordEvent(tx, {
      worldId: input.worldId,
      kind: 'talk',
      actorId: speakers[0]!.id,
      locationId,
      summary,
      payload: { topic },
      witnessActorIds: [...ids],
      heardActorIds: room.filter((id) => !ids.has(id)),
    })
  })
}

/**
 * 转述：同一个屋檐下，已经知道的人会把刚发生的事说给不知道的人。
 * 只有真的碰上才会传——空无一人的街道不会自己流传闲话；街上没人提，传闻一天后就淡了。
 */
async function spreadGossip(db: DB, worldId: string): Promise<number> {
  const since = now() - TALK_WINDOW_MS
  const locations = await repo.listLocations(db, worldId)
  let told = 0

  for (const location of locations) {
    const actors = await repo.listActorsAtLocation(db, worldId, location.id)
    // 一个人待在原地不叫转述
    if (actors.length < 2) continue
    const events = await repo.listLocationTalkEvents(db, worldId, location.id, since, TALK_SPREAD_LIMIT)
    if (events.length === 0) continue

    for (const event of events) {
      const witnesses = await repo.listEventWitnesses(db, event.id)
      const known = new Set(witnesses.map((row) => row.actor_id))
      const knowers = actors.filter((row) => known.has(row.id))
      // 没有知情者在场，谁也说不出这件事
      if (knowers.length === 0) continue
      const ignorant = actors.filter((row) => !known.has(row.id))
      if (ignorant.length === 0) continue
      await repo.addWitnesses(
        db,
        event.id,
        ignorant.map((row) => row.id),
        'told',
        knowers[0]!.id,
      )
      told += ignorant.length
    }
  }
  return told
}

/**
 * 只在双方同处一地且刚聊过天时记录离场。旁白和真实移动同事务落库，
 * 调用方在事务提交后广播，不给远程、日常或长时间没在玩的会话发消息。
 */
const COMPANION_DEPARTURE_WINDOW_MS = 5 * 60_000
async function writeCompanionDeparture(
  tx: DB,
  world: repo.WorldRow,
  actor: repo.ActorRow,
  destinationId: string,
  reason: string,
  ts: number,
): Promise<Message | null> {
  if (actor.kind !== 'ai' || !actor.location_id || destinationId === actor.location_id) return null
  const scene = await one<{ conversation_id: string }>(tx, `
    SELECT s.conversation_id
    FROM ai_sessions s
    JOIN conversations c ON c.id = s.conversation_id AND c.deleted_at IS NULL
    JOIN conversation_members cm ON cm.conversation_id = c.id
      AND cm.user_id = c.ai_owner_user_id AND cm.left_at IS NULL
    JOIN ai_personas p ON p.id = s.persona_id AND p.deleted_at IS NULL
      AND p.is_system = 0 AND p.is_assistant = 0
    JOIN world_actors self ON self.world_id = s.world_id
      AND self.kind = 'user' AND self.user_id = c.ai_owner_user_id
    LEFT JOIN user_settings prefs ON prefs.user_id = c.ai_owner_user_id
    JOIN LATERAL (
      SELECT m.created_at FROM messages m
      WHERE m.conversation_id = c.id AND m.sender_id = c.ai_owner_user_id
        AND m.sender_type = 'user' AND m.deleted_at IS NULL AND m.created_at >= ?
        AND NOT EXISTS (SELECT 1 FROM message_user_deletions d
                        WHERE d.message_id = m.id AND d.user_id = m.sender_id)
      ORDER BY m.seq DESC LIMIT 1
    ) recent ON TRUE
    WHERE s.world_id = ? AND s.actor_id = ? AND s.chat_mode = 'roleplay'
      AND c.type = 'ai' AND c.ai_owner_user_id = ? AND self.location_id = ?
      AND COALESCE(prefs.neno_world_enabled, 1) <> 0
      AND COALESCE(prefs.roleplay_enabled, 1) <> 0
    ORDER BY recent.created_at DESC, s.conversation_id LIMIT 1
  `, [ts - COMPANION_DEPARTURE_WINDOW_MS, world.id, actor.id, world.owner_id, actor.location_id])
  if (!scene) return null
  return appendSystemMessage(tx, {
    conversationId: scene.conversation_id,
    senderType: 'system',
    type: 'system',
    content: `*${actor.name}${reason}*`,
    broadcast: false,
  }).catch(() => null)
}

async function lockActor(db: DB, worldId: string, actorId: string): Promise<repo.ActorRow | undefined> {
  return one<repo.ActorRow>(db, 'SELECT * FROM world_actors WHERE world_id = ? AND id = ? FOR UPDATE', [worldId, actorId])
}

async function publishDeparture(db: DB, notice: Message | null): Promise<void> {
  if (notice) await emitMessageCreated(db, notice, null).catch(() => undefined)
}

/* ------------------------------ 移动 ------------------------------ */

export async function moveActor(
  db: DB,
  input: { worldId: string; ownerId: string; actorId: string; locationId: string; activity?: string },
): Promise<{ locationName: string }> {
  return moveWithCompanion(db, input).then((result) => ({ locationName: result.locationName }))
}

/**
 * 带同伴的移动：用户说「我们去河岸咖啡」时，站在他旁边的人一起过去。
 * 正在上班的人不会被带走——她得留在岗位上。
 */
export async function moveWithCompanion(
  db: DB,
  input: {
    worldId: string
    ownerId: string
    actorId: string
    locationId: string
    companionId?: string | null
    activity?: string
  },
): Promise<{ locationName: string; movedNames: string[] }> {
  const world = await getWorld(db, input.ownerId, input.worldId)
  const location = await repo.findLocation(db, input.locationId)
  if (!location || location.world_id !== world.id) throw err.notFound('地点不存在')

  const actor = await repo.findActor(db, input.actorId)
  if (!actor || actor.world_id !== world.id) throw err.notFound('人物不存在')

  // 同伴只有本来就跟他在同一个地方、而且没在上班时才一起走
  const companion =
    input.companionId && input.companionId !== actor.id
      ? await repo.findActor(db, input.companionId)
      : undefined
  const together =
    !!companion &&
    companion.world_id === world.id &&
    companion.location_id === actor.location_id &&
    companion.activity_kind !== 'working'

  // 已经站在这里：不重复写事件。模型重复调工具、或兜底与工具撞车时都会走到这一步
  if (actor.location_id === location.id) {
    return { locationName: location.name, movedNames: [] }
  }

  const ts = now()
  await withTx(db, async (tx) => {
    await repo.updateActorState(tx, actor.id, {
      locationId: location.id,
      activity: input.activity?.trim() || `在${location.name}`,
      activityKind: 'idle',
      ts,
    })
    if (together && companion) {
      // 只是换地方，不重置他手上的事：正在逛的人被改成 idle，上下文就丢了
      await repo.updateActorState(tx, companion.id, {
        locationId: location.id,
        activity: `在${location.name}`,
        activityKind: companion.activity_kind || 'idle',
        ts,
      })
    }
    const movedIds = together && companion ? [actor.id, companion.id] : [actor.id]
    const movedNames = together && companion ? [actor.name, companion.name] : [actor.name]
    await recordEvent(tx, {
      worldId: world.id,
      kind: 'move',
      actorId: actor.id,
      locationId: location.id,
      summary: `${movedNames.join('和')}去了${location.name}`,
      witnessActorIds: [...movedIds, ...(await witnessesAt(tx, world.id, location.id))],
      ts,
    })
    await repo.touchWorld(tx, world.id, ts)
  })
  return { locationName: location.name, movedNames: together && companion ? [actor.name, companion.name] : [actor.name] }
}

/* ------------------------------ 作息 ------------------------------ */

/** 镇上的住处：没有指定就先住公共场所里的第一间「家」 */
async function defaultHomeLocationId(db: DB, worldId: string): Promise<string | null> {
  const locations = await repo.listLocations(db, worldId)
  return locations.find((row) => row.kind === 'home')?.id ?? null
}

/**
 * 给一个 AI 排一份默认作息。
 * 没有作息的人不会自己走动，地图上就永远是一颗静止的圆点；
 * 作息是规则推出来的，不进模型，也不作工资依据。
 */
export async function ensureRoutinePlan(
  db: DB,
  input: { worldId: string; actorId: string },
): Promise<repo.RoutineRow[]> {
  const actor = await repo.findActor(db, input.actorId)
  if (!actor || actor.kind !== 'ai') return []

  const existing = await repo.listActorRoutines(db, actor.id)
  if (existing.length > 0) return existing

  const locations = await repo.listLocations(db, input.worldId)
  const home =
    (actor.home_location_id ? locations.find((row) => row.id === actor.home_location_id) : undefined) ??
    locations.find((row) => row.kind === 'home')
  if (!home) return []

  // 能去的地方就是镇上除住处外的所有地点；先去哪儿由 actorId 决定，重算不会变
  const spots = locations
    .filter((row) => row.id !== home.id)
    .map((row) => ({ id: row.id, name: row.name }))

  const ts = now()
  const plan = planDefaultRoutine({ actorId: actor.id, homeLocationId: home.id, spots })
  if (!actor.housing_configured) await repo.setActorHome(db, actor.id, home.id, ts)
  for (const window of plan) {
    await repo.insertRoutine(db, {
      id: ulid(),
      world_id: input.worldId,
      actor_id: actor.id,
      location_id: window.locationId,
      weekdays: formatWeekdays(window.weekdays),
      start_minute: window.startMinute,
      end_minute: window.endMinute,
      activity: window.activity,
      activity_kind: window.activityKind,
      priority: window.priority,
      active: 1,
      created_at: ts,
    })
  }
  return repo.listActorRoutines(db, actor.id)
}

/**
 * 按作息把 AI 挪到此刻该在的地方。
 * 三条硬规则：在岗的人不动（归排班管）、和用户待在一起的人不动（不能把陪着聊天的人抢走）、
 * 已经在该在的地方不写事件（每次地图刷新都写一条就成了刷屏）。
 */
export async function reconcileActorRoutines(
  db: DB,
  input: { worldId: string; actorId: string },
): Promise<{ moved: boolean; locationName: string | null }> {
  const world = await repo.findWorld(db, input.worldId)
  if (!world) return { moved: false, locationName: null }
  const clock = clockOf(world)

  const actor = await repo.findActor(db, input.actorId)
  if (!actor || actor.kind !== 'ai') return { moved: false, locationName: null }

  // 班次生效时作息整体让位，哪怕人已经溜出去了也不再安排去处
  const shifts = await repo.listShiftsOfActor(db, actor.id)
  const onDuty = shifts.some((row) =>
    isShiftActive(
      {
        weekdays: parseWeekdays(row.weekdays),
        startMinute: row.start_minute,
        endMinute: row.end_minute,
      },
      clock.weekday,
      clock.minutes,
    ),
  )
  if (onDuty) return { moved: false, locationName: null }

  // 用户本人正和他待在同一个地方时不挪人：陪着聊天的人被作息拽走最毁沉浸
  const userActor = await repo.findActorByUser(db, world.id, world.owner_id)
  if (userActor && userActor.id !== actor.id && actor.location_id && userActor.location_id === actor.location_id) {
    return { moved: false, locationName: null }
  }

  const routines = await ensureRoutinePlan(db, { worldId: world.id, actorId: actor.id })
  if (routines.length === 0) return { moved: false, locationName: null }

  const picked = pickRoutine(
    routines.map((row) => ({
      locationId: row.location_id,
      weekdays: parseWeekdays(row.weekdays),
      startMinute: row.start_minute,
      endMinute: row.end_minute,
      activity: row.activity,
      activityKind: row.activity_kind,
      priority: row.priority,
    })),
    clock.weekday,
    clock.minutes,
  )
  if (!picked || picked.locationId === actor.location_id) return { moved: false, locationName: null }

  const location = await repo.findLocation(db, picked.locationId)
  if (!location) return { moved: false, locationName: null }

  const ts = now()
  await withTx(db, async (tx) => {
    await repo.updateActorState(tx, actor.id, {
      locationId: location.id,
      activity: picked.activity || `在${location.name}`,
      activityKind: picked.activityKind,
      ts,
    })
    await recordEvent(tx, {
      worldId: world.id,
      kind: 'roam',
      actorId: actor.id,
      locationId: location.id,
      summary: `${actor.name}来到${location.name}`,
      witnessActorIds: [actor.id, ...(await witnessesAt(tx, world.id, location.id))],
      ts,
    })
    await repo.touchWorld(tx, world.id, ts)
  })
  return { moved: true, locationName: location.name }
}

/* --------------------------- 店铺营收池 --------------------------- */

/**
 * 记一笔店铺账：营收池同步变动，账本留痕。
 * 收入类（sale）永远为正，所以不存在扣成负数的情况；支出走 payFromPool。
 */
async function postBusinessLedger(
  tx: DB,
  input: { world: repo.WorldRow; businessId: string; kind: string; amount: number; memo: string; key: string; ts: number },
): Promise<number> {
  const pool = await repo.lockBusiness(tx, input.businessId)
  const balanceAfter = (pool?.balance ?? 0) + input.amount
  await repo.updateBusinessBalance(tx, input.businessId, balanceAfter)
  await repo.insertBusinessLedger(tx, {
    id: ulid(),
    world_id: input.world.id,
    business_id: input.businessId,
    kind: input.kind,
    amount: input.amount,
    balance_after: balanceAfter,
    memo: input.memo,
    idempotency_key: input.key,
    created_at: input.ts,
  })
  return balanceAfter
}

/**
 * 从营收池付钱：池子里有多少付多少，不够的部分记在账上（这一版不强制关门）。
 * 付不出整笔也不拖欠记账——账本上永远有一行，说明这天该付多少、实付多少。
 */
async function payFromPool(
  tx: DB,
  input: { world: repo.WorldRow; businessId: string; kind: string; amount: number; memo: string; key: string; ts: number },
): Promise<{ paid: number; owed: number; balanceAfter: number }> {
  const pool = await repo.lockBusiness(tx, input.businessId)
  const balance = pool?.balance ?? 0
  const want = Math.max(0, Math.floor(input.amount))
  const paid = Math.min(balance, want)
  const balanceAfter = balance - paid
  await repo.updateBusinessBalance(tx, input.businessId, balanceAfter)
  await repo.insertBusinessLedger(tx, {
    id: ulid(),
    world_id: input.world.id,
    business_id: input.businessId,
    kind: input.kind,
    amount: -paid,
    balance_after: balanceAfter,
    memo: want > paid ? `${input.memo}（欠 ${want - paid}）` : input.memo,
    idempotency_key: input.key,
    created_at: input.ts,
  })
  return { paid, owed: want - paid, balanceAfter }
}

/* ------------------------------ 需求 ------------------------------ */

/** 两行需求合并成一个状态；缺行按初始值补，结算点取最早的共同起点 */
function needStateOf(rows: repo.NeedRow[], ts: number): NeedState {
  const of = new Map(rows.map((row) => [row.need_key, row]))
  const seed = initialNeedState(ts)
  const hunger = of.get('hunger')
  const energy = of.get('energy')
  return {
    hunger: hunger?.value ?? seed.hunger,
    energy: energy?.value ?? seed.energy,
    settledAt: Math.min(hunger?.settled_at ?? ts, energy?.settled_at ?? ts),
  }
}

async function saveNeedState(db: DB, actorId: string, state: NeedState): Promise<void> {
  await repo.upsertNeed(db, { actorId, needKey: 'hunger', value: state.hunger, settledAt: state.settledAt })
  await repo.upsertNeed(db, { actorId, needKey: 'energy', value: state.energy, settledAt: state.settledAt })
}

/** 地图坐标上的曼哈顿距离，用方框中心算 */
function shopDistance(from: repo.LocationRow | undefined, to: repo.LocationRow): number {
  if (!from) return 0
  return (
    Math.abs(from.x + from.w / 2 - (to.x + to.w / 2)) + Math.abs(from.y + from.h / 2 - (to.y + to.h / 2))
  )
}

export interface NeedRunResult {
  action: 'eat' | 'sleep' | 'starve' | 'none'
  hunger: number
  energy: number
  detail?: string
}

/**
 * 需求推进：饿了找吃的、困了回家睡。
 *
 * 全规则，不调模型——世界在没人看着的时候也要有人饿、有人吃饭。
 * 当前值一律按时间戳重新推导，所以离线八小时回来，人该有多饿就有多饿。
 */
export async function runActorNeeds(
  db: DB,
  input: { worldId: string; actorId: string },
): Promise<NeedRunResult> {
  const idle: NeedRunResult = { action: 'none', hunger: 0, energy: 0 }
  const world = await repo.findWorld(db, input.worldId)
  if (!world) return idle

  const actor = await repo.findActor(db, input.actorId)
  // 只有 AI 参与需求模拟：规则 NPC 与用户不掺，免得凭空冒出「你饿了」
  if (!actor || actor.world_id !== world.id || actor.kind !== 'ai') return idle

  const ts = now()
  const sleeping = actor.activity_kind === 'sleeping'
  const needTs = needsNow(world, ts)
  const current = tickNeeds({ state: needStateOf(await repo.listNeeds(db, actor.id), needTs), now: needTs, sleeping })
  await saveNeedState(db, actor.id, current)
  if (world.clock_mode === 'virtual' && world.clock_rate === 0) return { action: 'none', hunger: current.hunger, energy: current.energy }

  const action = decideNeedAction(current, sleeping)
  // 睡够了必须主动醒来：留着 'sleeping' 会让作息以为他还在睡，人就永远不动了
  if (action === 'none' && sleeping) {
    await repo.updateActorState(db, actor.id, { activity: '刚醒', activityKind: 'idle', ts })
    return { action: 'none', hunger: current.hunger, energy: current.energy, detail: '睡醒了' }
  }
  if (action === 'none') return { action: 'none', hunger: current.hunger, energy: current.energy }

  const clock = clockOf(world)
  const shifts = await repo.listShiftsOfActor(db, actor.id)
  const onDuty = shifts.some((row) =>
    isShiftActive(
      {
        weekdays: parseWeekdays(row.weekdays),
        startMinute: row.start_minute,
        endMinute: row.end_minute,
      },
      clock.weekday,
      clock.minutes,
    ),
  )

  if (action === 'sleep') {
    // 当班的人不能就地躺下，也不能被需求拽走——班次优先于作息与需求
    if (onDuty) return { action: 'none', hunger: current.hunger, energy: current.energy, detail: '在上班' }
    const homeId = actor.home_location_id ?? (await defaultHomeLocationId(db, world.id))
    if (!homeId) return { action: 'none', hunger: current.hunger, energy: current.energy }
    if (actor.activity_kind !== 'sleeping' || actor.location_id !== homeId) {
      const notice = await withTx(db, async (tx) => {
        const currentActor = await lockActor(tx, world.id, actor.id)
        if (!currentActor || currentActor.location_id !== actor.location_id ||
            (currentActor.activity_kind === 'sleeping' && currentActor.location_id === homeId)) return null
        const departure = await writeCompanionDeparture(tx, world, currentActor, homeId, '困了，先回家休息。', ts)
        await repo.updateActorState(tx, actor.id, {
          locationId: homeId,
          activity: '回家睡觉',
          activityKind: 'sleeping',
          ts,
        })
        await recordEvent(tx, {
          worldId: world.id,
          kind: 'sleep',
          actorId: actor.id,
          locationId: homeId,
          businessId: null,
          summary: `${actor.name}撑不住，回家睡了`,
          witnessActorIds: [actor.id, ...(await witnessesAt(tx, world.id, homeId))],
          ts,
        })
        return departure
      })
      await publishDeparture(db, notice)
    }
    return { action: 'sleep', hunger: current.hunger, energy: current.energy }
  }

  // ---------- 吃饭 ----------
  const [products, businesses, locations] = await Promise.all([
    repo.listWorldProducts(db, world.id),
    repo.listBusinesses(db, world.id),
    repo.listLocations(db, world.id),
  ])
  const locationOf = new Map(locations.map((row) => [row.id, row]))
  const here = actor.location_id ? locationOf.get(actor.location_id) : undefined
  const wallet = await repo.findWallet(db, actor.id)
  const balance = wallet?.balance ?? 0

  // 营业中、且还有 kind='food' 现货的店；本店排最前，其余按距离
  const shops = businesses
    .filter((row) => isOpenAt(row.open_minute, row.close_minute, clock.minutes))
    .map((business) => {
      const meal = pickMealProduct(
        products
          .filter((product) => product.business_id === business.id)
          .map((product) => ({
            id: product.id,
            name: product.name,
            kind: product.kind,
            price: product.price,
            stock: product.stock,
            onSale: product.on_sale === 1,
          })),
      )
      const location = locationOf.get(business.location_id)
      return meal && location
        ? {
            business,
            meal,
            location,
            atHere: location.id === actor.location_id,
            distance: shopDistance(here, location),
          }
        : null
    })
    .filter((row): row is NonNullable<typeof row> => !!row)
    .sort((a, b) => (a.atHere === b.atHere ? a.distance - b.distance : a.atHere ? -1 : 1))

  const meal = shops.find((row) => (!onDuty || row.atHere) && row.meal.price <= balance)
  if (!meal) {
    // 有店卖但买不起：记一次「饿了没钱」，让他自己开口跟人要。
    // 当班时走不开也不写——上班的人喊着没钱吃饭只会显得世界错乱。
    const broke = shops.length > 0 && !onDuty && balance < Math.min(...shops.map((row) => row.meal.price))
    if (broke && actor.activity_kind !== 'hungry') {
      await withTx(db, async (tx) => {
        await repo.updateActorState(tx, actor.id, {
          activity: '饿着肚子，身上没钱',
          activityKind: 'hungry',
          ts,
        })
        await recordEvent(tx, {
          worldId: world.id,
          kind: 'need',
          actorId: actor.id,
          locationId: actor.location_id,
          businessId: null,
          summary: `${actor.name}饿了，身上只有 ${balance} ${world.currency}`,
          witnessActorIds: [actor.id, ...(await witnessesAt(tx, world.id, actor.location_id))],
          ts,
        })
      })
    }
    return {
      action: broke ? 'starve' : 'none',
      hunger: current.hunger,
      energy: current.energy,
      detail: broke ? '没钱吃饭' : '没有开着的店卖吃的',
    }
  }

  // 一分钟一个幂等槽：同一分钟内重复对齐只成交一次，不会连吃两顿
  const bought = await purchaseProduct(db, {
    worldId: world.id,
    buyerActorId: actor.id,
    businessId: meal.business.id,
    productId: meal.meal.id,
    quantity: 1,
    idempotencyKey: `auto-meal:${actor.id}:${Math.floor(ts / 60_000)}`,
  })
  if (!bought.ok) {
    return { action: 'none', hunger: current.hunger, energy: current.energy, detail: bought.detail }
  }
  // 同一分钟里第二次对齐会读到原交易：这顿已经记过账，不能把饱腹再加一遍
  if (bought.replayed) {
    return { action: 'none', hunger: current.hunger, energy: current.energy, detail: bought.detail }
  }

  const fed: NeedState = {
    hunger: clampNeed(current.hunger + NEED_THRESHOLD.meal),
    energy: current.energy,
    settledAt: current.settledAt,
  }
  const notice = await withTx(db, async (tx) => {
    const currentActor = await lockActor(tx, world.id, actor.id)
    await saveNeedState(tx, actor.id, fed)
    // 若角色已被另一路径挪走，仍结算已吃到的饭，但不覆盖新位置。
    if (!currentActor || currentActor.location_id !== actor.location_id) return null
    const departure = await writeCompanionDeparture(
      tx, world, currentActor, meal.location.id, `饿了，先去${meal.business.name}吃点东西。`, ts,
    )
    await repo.updateActorState(tx, actor.id, {
      locationId: meal.location.id,
      activity: `在${meal.business.name}吃${meal.meal.name}`,
      activityKind: 'eating',
      ts,
    })
    return departure
  })
  await publishDeparture(db, notice)
  return {
    action: 'eat',
    hunger: fed.hunger,
    energy: fed.energy,
    detail: `${meal.business.name}的${meal.meal.name}，${bought.total} ${world.currency}`,
  }
}

/* ------------------------------ 转账 ------------------------------ */

export type TransferFailure = 'not_found' | 'not_nearby' | 'insufficient_funds' | 'invalid_amount'

export interface TransferResult {
  ok: boolean
  reason?: TransferFailure
  detail?: string
  toName?: string
  amount?: number
  balanceAfter?: number
  replayed?: boolean
}

/** 一次转账的上限：钱是这个世界里稀缺的东西，别让它被一句话抹平 */
export const TRANSFER_MAX = 10_000

/**
 * 把钱给身边的人。
 * 只允许同地点——隔着半座镇子递钱，故事和账目都对不上。
 */
export async function transferToActor(
  db: DB,
  input: {
    worldId: string
    ownerId: string
    fromActorId: string
    toActorId: string
    amount: number
    memo?: string
    idempotencyKey: string
  },
): Promise<TransferResult> {
  const world = await getWorld(db, input.ownerId, input.worldId)
  const amount = Math.floor(input.amount)
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, reason: 'invalid_amount', detail: '金额要是正整数' }
  }
  if (amount > TRANSFER_MAX) {
    return { ok: false, reason: 'invalid_amount', detail: `一次最多 ${TRANSFER_MAX} ${world.currency}` }
  }
  if (input.fromActorId === input.toActorId) {
    return { ok: false, reason: 'invalid_amount', detail: '不能给自己' }
  }

  const ts = now()
  return withTx(db, async (tx) => {
    const from = await repo.findActor(tx, input.fromActorId)
    const to = await repo.findActor(tx, input.toActorId)
    if (!from || !to || from.world_id !== world.id || to.world_id !== world.id) {
      return { ok: false, reason: 'not_found', detail: '没有找到这个人' } satisfies TransferResult
    }
    if (!from.location_id || from.location_id !== to.location_id) {
      return { ok: false, reason: 'not_nearby', detail: `${to.name}不在你身边` } satisfies TransferResult
    }

    const outKey = `${input.idempotencyKey}:out`
    const previous = await repo.findTransactionByKey(tx, outKey)
    if (previous) {
      const wallet = await repo.findWallet(tx, from.id)
      return {
        ok: true,
        replayed: true,
        toName: to.name,
        amount,
        balanceAfter: wallet?.balance ?? previous.balance_after,
      } satisfies TransferResult
    }

    const fromWallet = await repo.lockWallet(tx, from.id)
    if (!fromWallet) return { ok: false, reason: 'not_found', detail: '你还没有钱包' } satisfies TransferResult
    if (fromWallet.balance < amount) {
      return {
        ok: false,
        reason: 'insufficient_funds',
        detail: `余额 ${fromWallet.balance} 不够 ${amount}`,
      } satisfies TransferResult
    }

    const memo = input.memo?.trim() || ''
    const fromAfter = fromWallet.balance - amount
    await repo.updateWallet(tx, from.id, { balance: fromAfter, income: 0, expense: amount, ts })
    await repo.insertTransaction(tx, {
      id: ulid(),
      world_id: world.id,
      actor_id: from.id,
      kind: 'transfer_out',
      amount: -amount,
      balance_after: fromAfter,
      business_id: null,
      product_id: null,
      quantity: 1,
      memo: memo || `给了${to.name}`,
      idempotency_key: outKey,
      created_at: ts,
    })

    const toWallet = await repo.lockWallet(tx, to.id)
    if (toWallet) {
      const toAfter = toWallet.balance + amount
      await repo.updateWallet(tx, to.id, { balance: toAfter, income: amount, expense: 0, ts })
      await repo.insertTransaction(tx, {
        id: ulid(),
        world_id: world.id,
        actor_id: to.id,
        kind: 'transfer_in',
        amount,
        balance_after: toAfter,
        business_id: null,
        product_id: null,
        quantity: 1,
        memo: memo || `从${from.name}那里拿的`,
        idempotency_key: `${input.idempotencyKey}:in`,
        created_at: ts,
      })
    }

    await recordEvent(tx, {
      worldId: world.id,
      kind: 'transfer',
      actorId: from.id,
      locationId: from.location_id,
      businessId: null,
      summary: `${from.name}给了${to.name} ${amount} ${world.currency}`,
      witnessActorIds: [from.id, to.id, ...(await witnessesAt(tx, world.id, from.location_id))],
      ts,
    })
    await repo.touchWorld(tx, world.id, ts)

    return { ok: true, toName: to.name, amount, balanceAfter: fromAfter } satisfies TransferResult
  })
}

/** 转账幂等键：同一轮生成里重复调工具只算一次 */
export function giveMoneyIdempotencyKey(prefix: string, args: { targetId: string; amount: number }): string {
  const digest = createHash('sha1').update(JSON.stringify(args)).digest('hex').slice(0, 16)
  return `give:${prefix}:${digest}`
}

/* ------------------------------ 购买 ------------------------------ */

export type PurchaseFailure =
  | 'not_found'
  | 'closed'
  | 'not_on_sale'
  | 'sold_out'
  | 'insufficient_funds'
  | 'price_changed'

export interface PurchaseResult {
  ok: boolean
  reason?: PurchaseFailure
  /** 幂等重放：这笔交易之前已经成功过，本次没有再扣钱 */
  replayed?: boolean
  transactionId?: string
  balanceBefore?: number
  balanceAfter?: number
  price?: number
  quantity?: number
  total?: number
  productName?: string
  businessName?: string
  /** 失败时给模型看的补充信息（余额、售价、替代品） */
  detail?: string
}

/**
 * 购买：价格、库存、营业状态、余额全部以数据库为准，一次事务内完成。
 * 幂等键由调用方提供（同一轮生成内稳定），唯一约束保证重放不会二次扣款。
 */
export async function purchaseProduct(
  db: DB,
  input: {
    worldId: string
    buyerActorId: string
    businessId?: string
    productId?: string
    productName?: string
    quantity?: number
    idempotencyKey: string
    /** 谁在执行这次交易（NPC 店员代客下单时是店员的 actorId） */
    handledByActorId?: string | null
    /** 场景购买只在买家实际站在店里时成交；直接使用 API 的其它购买方式不受影响。 */
    requiredLocationId?: string
    expectedUnitPrice?: number
  },
): Promise<PurchaseResult> {
  const quantity = Math.max(1, Math.min(20, Math.floor(input.quantity ?? 1)))

  return withTx(db, async (tx) => {
    await lockWorldClock(tx, input.worldId)
    const world = await repo.findWorld(tx, input.worldId)
    if (!world) return { ok: false, reason: 'not_found', detail: '世界不存在' } satisfies PurchaseResult
    const buyer = await repo.findActor(tx, input.buyerActorId)
    if (!buyer || buyer.world_id !== world.id) {
      return { ok: false, reason: 'not_found', detail: '买家不存在' } satisfies PurchaseResult
    }

    // 幂等前置：同一笔请求重放直接返回原交易，不再校验库存与余额
    const previous = await repo.findTransactionByKey(tx, input.idempotencyKey)
    if (previous) {
      const product = previous.product_id ? await repo.findProduct(tx, previous.product_id) : undefined
      const business = previous.business_id ? await repo.findBusiness(tx, previous.business_id) : undefined
      return {
        ok: true,
        replayed: true,
        transactionId: previous.id,
        balanceAfter: previous.balance_after,
        price: previous.quantity ? Math.abs(previous.amount) / previous.quantity : undefined,
        quantity: previous.quantity,
        total: Math.abs(previous.amount),
        productName: product?.name,
        businessName: business?.name,
      } satisfies PurchaseResult
    }

    if (input.requiredLocationId) {
      const [current] = await all<repo.ActorRow>(
        tx,
        'SELECT * FROM world_actors WHERE id = ? AND world_id = ? FOR UPDATE',
        [buyer.id, world.id],
      )
      if (current?.location_id !== input.requiredLocationId) {
        return { ok: false, reason: 'not_found', detail: '你已经离开这家店' } satisfies PurchaseResult
      }
    }

    // 商品 id 优先：它自带所属店铺，不依赖买家站在哪
    let product = input.productId ? await repo.findProduct(tx, input.productId) : undefined
    let business = input.businessId
      ? await repo.findBusiness(tx, input.businessId)
      : product
        ? await repo.findBusiness(tx, product.business_id)
        : buyer.location_id
          ? await repo.findBusinessAtLocation(tx, world.id, buyer.location_id)
          : undefined
    if (!business || business.world_id !== world.id) {
      return { ok: false, reason: 'not_found', detail: '没有找到这家店' } satisfies PurchaseResult
    }
    if (!product && input.productName) {
      product = await repo.findProductByName(tx, business.id, input.productName)
    }
    if (!product || product.business_id !== business.id) {
      return {
        ok: false,
        reason: 'not_found',
        businessName: business.name,
        detail: `${business.name}没有这个商品`,
      } satisfies PurchaseResult
    }
    if (input.expectedUnitPrice !== undefined) {
      const [lockedBusiness] = await all<repo.BusinessRow>(tx, 'SELECT * FROM world_businesses WHERE id = ? FOR UPDATE', [business.id])
      if (!lockedBusiness || lockedBusiness.world_id !== world.id) {
        return { ok: false, reason: 'not_found', detail: '店铺已发生变化，请刷新后重试' } satisfies PurchaseResult
      }
      business = lockedBusiness
    }
    if (input.requiredLocationId && business.location_id !== input.requiredLocationId) {
      return { ok: false, reason: 'not_found', detail: '商品不在这家店出售，请刷新后重试' } satisfies PurchaseResult
    }
    if (input.expectedUnitPrice !== undefined) {
      const [lockedProduct] = await all<repo.ProductRow>(tx, 'SELECT * FROM world_products WHERE id = ? FOR UPDATE', [product.id])
      if (!lockedProduct || lockedProduct.business_id !== business.id) {
        return { ok: false, reason: 'not_found', detail: '商品已发生变化，请刷新后重试' } satisfies PurchaseResult
      }
      product = lockedProduct
      if (product.price !== input.expectedUnitPrice) {
        return { ok: false, reason: 'price_changed', detail: '商品价格已变化，请刷新后重新确认' } satisfies PurchaseResult
      }
    }
    const clock = clockOf(world)
    if (!isOpenAt(business.open_minute, business.close_minute, clock.minutes)) {
      return {
        ok: false,
        reason: 'closed',
        businessName: business.name,
        productName: product.name,
        detail: `${business.name}营业时间是 ${renderOpenHours(business.open_minute, business.close_minute)}，现在没营业`,
      } satisfies PurchaseResult
    }
    if (product.on_sale !== 1) {
      return {
        ok: false,
        reason: 'not_on_sale',
        businessName: business.name,
        productName: product.name,
        detail: `${product.name}已下架`,
      } satisfies PurchaseResult
    }
    if (product.stock !== null && product.stock < quantity) {
      return {
        ok: false,
        reason: 'sold_out',
        businessName: business.name,
        productName: product.name,
        price: product.price,
        detail: `${product.name}只剩 ${Math.max(0, product.stock)} 份`,
      } satisfies PurchaseResult
    }

    const wallet = await repo.lockWallet(tx, buyer.id)
    if (!wallet) return { ok: false, reason: 'not_found', detail: '买家没有钱包' } satisfies PurchaseResult

    const total = product.price * quantity
    if (wallet.balance < total) {
      return {
        ok: false,
        reason: 'insufficient_funds',
        balanceBefore: wallet.balance,
        balanceAfter: wallet.balance,
        price: product.price,
        quantity,
        total,
        productName: product.name,
        businessName: business.name,
        detail: `余额 ${wallet.balance} 不够，需要 ${total}`,
      } satisfies PurchaseResult
    }

    // 库存：条件更新，并发下单时谁先扣到谁赢
    if (product.stock !== null) {
      const taken = await repo.takeStock(tx, product.id, quantity)
      if (taken === 0) {
        return {
          ok: false,
          reason: 'sold_out',
          businessName: business.name,
          productName: product.name,
          detail: `${product.name}刚刚卖完了`,
        } satisfies PurchaseResult
      }
    }

    const ts = now()
    const balanceAfter = wallet.balance - total
    await repo.updateWallet(tx, buyer.id, { balance: balanceAfter, income: 0, expense: total, ts })

    // 顾客付的钱进店铺营收池，同时把进价单独记一笔：账本上才看得出毛利
    await postBusinessLedger(tx, {
      world,
      businessId: business.id,
      kind: 'sale',
      amount: total,
      memo: `${buyer.name} 买了 ${product.name}×${quantity}`,
      key: `sale:${input.idempotencyKey}`,
      ts,
    })
    const costTotal = product.cost * quantity
    if (costTotal > 0) {
      await postBusinessLedger(tx, {
        world,
        businessId: business.id,
        kind: 'cost',
        amount: -costTotal,
        memo: `${product.name}×${quantity} 的进价`,
        key: `cost:${input.idempotencyKey}`,
        ts,
      })
    }

    await repo.addInventoryItem(tx, {
      actorId: buyer.id,
      itemKey: product.prod_key,
      name: product.name,
      kind: product.kind,
      quantity,
      ts,
    })

    const transactionId = ulid()
    await repo.insertTransaction(tx, {
      id: transactionId,
      world_id: world.id,
      actor_id: buyer.id,
      kind: 'purchase',
      amount: -total,
      balance_after: balanceAfter,
      business_id: business.id,
      product_id: product.id,
      quantity,
      memo: `${business.name}·${product.name}`,
      idempotency_key: input.idempotencyKey,
      created_at: ts,
    })

    // 只让店里的人记住这单：把每个在场者都写一遍，账目流水会把人的记忆全淹掉
    const presentActors = await repo.listActorsAtLocation(tx, world.id, business.location_id)
    const witnessIds = presentActors.map((row) => row.id)
    const purchaseNote = `${buyer.name}在${business.name}买了${product.name}×${quantity}，花了 ${total} ${world.currency}`.slice(
      0,
      200,
    )
    for (const witness of presentActors) {
      if (witness.id === buyer.id || witness.kind === 'user') continue
      // 同一句话已经记过就不重复记：反复买同一样东西不该刷出十几条一样的记忆
      const known = await memoryRepo.listActive(tx, world.owner_id, [{ scope: 'actor', scopeId: witness.id }], 5)
      if (known.some((row) => row.content === purchaseNote)) continue
      await rememberForActor(tx, {
        ownerId: world.owner_id,
        actorId: witness.id,
        content: purchaseNote,
        importance: 0.35,
      })
    }
    await recordEvent(tx, {
      worldId: world.id,
      kind: 'purchase',
      actorId: buyer.id,
      locationId: business.location_id,
      businessId: business.id,
      summary: `${buyer.name}在${business.name}买了${product.name}×${quantity}，花了 ${total} ${world.currency}`,
      payload: { productId: product.id, quantity, total, transactionId },
      witnessActorIds: [...witnessIds, buyer.id],
      ts,
    })
    await repo.touchWorld(tx, world.id, ts)

    return {
      ok: true,
      transactionId,
      balanceBefore: wallet.balance,
      balanceAfter,
      price: product.price,
      quantity,
      total,
      productName: product.name,
      businessName: business.name,
    } satisfies PurchaseResult
  })
}

/**
 * 购买的幂等键。工具调用与规则兜底必须用同一套算法——
 * 同一轮里模型又调了一次工具，也只是读回这一笔，不会二次扣款。
 */
export function purchaseIdempotencyKey(
  prefix: string,
  args: { productName: string; quantity: number; businessId: string },
): string {
  const digest = createHash('sha1')
    .update(JSON.stringify({ productName: args.productName, quantity: args.quantity, businessId: args.businessId }))
    .digest('hex')
    .slice(0, 16)
  return `purchase:${prefix}:${digest}`
}

/**
 * 购买兜底：用户说「买瓶水」时由服务端直接成交，不等模型调工具。
 *
 * 规则只在用户站在店里时生效——不在店里就没有可买的货架，
 * 线上代购之类的事交给工具和对话本身。识别不出商品、或者这句像是在问价，
 * 都返回 null，让模型照常发挥。
 */
export async function applyPurchaseIntent(
  db: DB,
  input: {
    worldId: string
    userActorId: string
    text: string
    /** 本轮生成的幂等前缀，与工具侧一致 */
    generationKey: string
    /** 店员（被 @ 的 NPC）；只用于记账归属 */
    handledByActorId?: string | null
  },
): Promise<{ result: PurchaseResult; currency: string; productId: string } | null> {
  const world = await repo.findWorld(db, input.worldId)
  if (!world) return null

  const buyer = await repo.findActor(db, input.userActorId)
  if (!buyer || buyer.world_id !== world.id) return null
  if (!buyer.location_id) return null

  const businesses = await repo.listBusinesses(db, world.id)
  const here = businesses.filter((row) => row.location_id === buyer.location_id)
  // 同一地点有几家商店、或这句话提到另一家店时，不能让兜底买错店。
  if (here.length !== 1) return null
  const business = here[0]!
  if (businesses.some((row) => row.id !== business.id && input.text.includes(row.name))) return null

  const products = await repo.listProducts(db, business.id)
  const intent = detectPurchaseIntent(
    input.text,
    products.map((row) => ({
      id: row.id,
      name: row.name,
      price: row.price,
      stock: row.stock,
      onSale: row.on_sale === 1,
    })),
  )
  if (!intent) return null

  const result = await purchaseProduct(db, {
    worldId: world.id,
    buyerActorId: input.userActorId,
    businessId: business.id,
    productId: intent.product.id,
    quantity: intent.quantity,
    idempotencyKey: purchaseIdempotencyKey(input.generationKey, {
      productName: intent.product.name,
      quantity: intent.quantity,
      businessId: business.id,
    }),
    handledByActorId: input.handledByActorId ?? null,
    requiredLocationId: business.location_id,
  })
  return { result, currency: world.currency, productId: intent.product.id }
}

/* ------------------------------ 查询视图 ------------------------------ */

export async function actOnInventory(db: DB, input: { worldId: string; ownerId: string; itemKey: string; quantity: number; action: 'consume' | 'give'; targetActorId?: string; clientNonce: string; note?: string }): Promise<{ summary: string }> {
  if (!input.itemKey || !input.clientNonce || !Number.isSafeInteger(input.quantity) || input.quantity < 1 || input.quantity > 100000 || (input.action !== 'consume' && input.action !== 'give') || (input.action === 'give' && !input.targetActorId)) throw err.validation('物品操作参数不合法')
  const note = input.note?.trim() || undefined
  if (note && (input.action !== 'give' || note.length > 120)) throw err.validation('赠言不合法')
  return withTx(db, async (tx) => {
    const world = await getWorld(tx, input.ownerId, input.worldId)
    const self = await repo.findActorByUser(tx, world.id, input.ownerId)
    if (!self) throw err.forbidden('你在这个世界没有身份')
    // Serialize retries and operations for this owner, including opposite transfers.
    await one(tx, 'SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`inventory:${world.id}:${input.ownerId}`])
    const request = JSON.stringify(note ? [input.itemKey, input.quantity, input.action, input.targetActorId ?? null, note] : [input.itemKey, input.quantity, input.action, input.targetActorId ?? null])
    const previous = await one<{ request: string; summary: string }>(tx, 'SELECT request, summary FROM world_inventory_actions WHERE world_id = ? AND actor_id = ? AND nonce = ?', [world.id, self.id, input.clientNonce])
    if (previous) {
      if (previous.request !== request) throw err.conflict('操作编号已用于其他请求')
      return { summary: previous.summary }
    }
    const ids = input.action === 'give' ? [self.id, input.targetActorId!] : [self.id]
    const actors = await all<repo.ActorRow>(tx, 'SELECT * FROM world_actors WHERE world_id = ? AND id = ANY(?::text[]) ORDER BY id FOR UPDATE', [world.id, ids])
    const from = actors.find((actor) => actor.id === self.id)
    const target = actors.find((actor) => actor.id === input.targetActorId)
    if (!from || from.user_id !== input.ownerId || from.activity_kind === 'gone') throw err.forbidden()
    if (input.action === 'give' && (!target || target.id === from.id || target.activity_kind === 'gone' || !from.location_id || target.location_id !== from.location_id)) throw err.validation('只能赠送给同一地点的人')
    const item = await one<repo.InventoryRow>(tx, 'SELECT * FROM world_inventory WHERE actor_id = ? AND item_key = ? FOR UPDATE', [from.id, input.itemKey])
    if (!item || item.quantity < input.quantity) throw err.conflict('背包中物品数量不足')
    if (input.action === 'consume' && item.kind !== 'food' && item.kind !== 'drink') throw err.validation('这个物品不能食用或饮用')
    const ts = now()
    await run(tx, 'UPDATE world_inventory SET quantity = quantity - ?, updated_at = ? WHERE actor_id = ? AND item_key = ?', [input.quantity, ts, from.id, item.item_key])
    if (target && input.action === 'give') await repo.addInventoryItem(tx, { actorId: target.id, itemKey: item.item_key, name: item.name, kind: item.kind, quantity: input.quantity, ts })
    const summary = input.action === 'give' ? `${from.name}把${input.quantity}份${item.name}赠送给${target!.name}。` : `${from.name}${item.kind === 'drink' ? '喝了' : '吃了'}${input.quantity}份${item.name}。`
    await recordEvent(tx, { worldId: world.id, actorId: from.id, locationId: from.location_id, kind: input.action === 'give' ? 'item_gift' : 'item_consume', summary, witnessActorIds: [...new Set([from.id, ...(await witnessesAt(tx, world.id, from.location_id))])], ts })
    await run(tx, 'INSERT INTO world_inventory_actions (world_id, actor_id, nonce, request, summary) VALUES (?, ?, ?, ?, ?)', [world.id, from.id, input.clientNonce, request, summary])
    if (note && target && input.action === 'give') await run(tx, 'INSERT INTO world_gift_notes (world_id, sender_actor_id, recipient_actor_id, nonce, item_name, quantity, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [world.id, from.id, target.id, input.clientNonce, item.name, input.quantity, note, ts])
    return { summary }
  })
}

export async function listInventory(db: DB, actorId: string): Promise<WorldInventoryItemView[]> {
  const rows = await repo.listInventory(db, actorId)
  return rows.map((row) => ({ key: row.item_key, name: row.name, kind: row.kind, quantity: row.quantity }))
}

export async function listTransactions(db: DB, actorId: string, limit = 20): Promise<WorldTransactionView[]> {
  const rows = await repo.listTransactions(db, actorId, Math.max(1, Math.min(100, limit)))
  if (rows.length === 0) return []

  const productIds = [...new Set(rows.map((row) => row.product_id).filter((id): id is string => !!id))]
  const businessIds = [...new Set(rows.map((row) => row.business_id).filter((id): id is string => !!id))]
  const [products, businesses] = await Promise.all([
    Promise.all(productIds.map((id) => repo.findProduct(db, id))),
    Promise.all(businessIds.map((id) => repo.findBusiness(db, id))),
  ])
  const productName = new Map(products.filter((row) => !!row).map((row) => [row!.id, row!.name]))
  const businessName = new Map(businesses.filter((row) => !!row).map((row) => [row!.id, row!.name]))

  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    amount: row.amount,
    balanceAfter: row.balance_after,
    businessName: row.business_id ? (businessName.get(row.business_id) ?? null) : null,
    productName: row.product_id ? (productName.get(row.product_id) ?? null) : null,
    quantity: row.quantity,
    memo: row.memo,
    createdAt: row.created_at,
  }))
}

/* --------------------------- 上下文组装 --------------------------- */

export interface WorldContextBundle {
  text: string
  clockLabel: string
  self: {
    actorId: string
    actorName: string
    locationId: string | null
    locationName: string
  }
  /** 当前会话的 AI Actor 与用户 Actor，供工具与调度使用 */
  actorId: string
  userActorId: string | null
}

/**
 * 给提示词用的世界状态。
 * 只取这个 Actor 能感知的东西：同地点的人、所在地点的店铺状态、自己被记录的事件。
 */
export async function buildWorldContext(
  db: DB,
  input: {
    ownerId: string
    worldId: string
    actorId: string
    budgetTokens: number
    /** 预览等只读场景传 false：不触发排班对齐与打卡/工资结算写入 */
    reconcile?: boolean
    includeAppointmentInvites?: boolean
    includePrivateGiftNotes?: boolean
  },
): Promise<WorldContextBundle> {
  let world = await getWorld(db, input.ownerId, input.worldId)
  const behavior = await readWorldBehavior(db, world.owner_id).catch(() => DEFAULT_WORLD_BEHAVIOR)
  // 读上下文前先对齐：到点自动到岗、离开即暂停计时，模型看到的是对齐后的事实
  if (input.reconcile !== false) {
    await reconcileActorShifts(db, {
      worldId: world.id,
      actorId: input.actorId,
      behavior,
    }).catch(() => null)
    world = await getWorld(db, input.ownerId, input.worldId)
  }
  const clock = clockOf(world)

  const actor = await repo.findActor(db, input.actorId)
  if (!actor) throw err.notFound('人物不存在')

  const location = actor.location_id ? await repo.findLocation(db, actor.location_id) : undefined
  const [wallet, inventory, presentActors, npcs, business, events, userActor, talkEvents] = await Promise.all([
    repo.findWallet(db, actor.id),
    repo.listInventory(db, actor.id),
    location ? repo.listActorsAtLocation(db, world.id, location.id) : Promise.resolve([]),
    repo.listNpcs(db, world.id),
    location ? repo.findBusinessAtLocation(db, world.id, location.id) : Promise.resolve(undefined),
    repo.listWitnessedEvents(db, actor.id, 5),
    repo.findActorByUser(db, world.id, input.ownerId),
    // 脚下这块地方最近发生过什么：站在这里就听得见，不必先有 witness 记录
    location && behavior.gossip
      ? repo.listLocationTalkEvents(db, world.id, location.id, now() - TALK_WINDOW_MS, TALK_SPREAD_LIMIT)
      : Promise.resolve([]),
  ])
  // 自己已经亲历或听过的事件不再当传闻说一遍
  const witnessedIds = new Set(events.map((event) => event.id))
  const heard = talkEvents
    .filter((event) => !witnessedIds.has(event.id))
    .slice(0, TALK_CONTEXT_LIMIT)
    .map((event) => ({ text: event.summary }))
  const memories = actor.kind === 'user' ? [] : await actorMemories(db, input.ownerId, actor.id, 3)
  // 脚下是店铺时把价目一起带上，和 business 各自取一次，省掉一次额外等锁
  const businessProducts = business ? await repo.listProducts(db, business.id) : []

  const currentTs = now()
  const needTs = needsNow(world, currentTs)
  const sinceDayStart = currentTs - worldClock(world.tz, currentTs).minutes * 60_000
  const todayIncome = await repo.sumIncomeSince(db, actor.id, sinceDayStart)

  const npcOf = new Map(npcs.map((row) => [row.actor_id, row]))

  // 身体状态是推导值，读出来就能用；写回交给 reconcileWorld，读路径不改库
  const actorNeeds =
    actor.kind === 'ai'
      ? tickNeeds({
          state: needStateOf(await repo.listNeeds(db, actor.id), needTs),
          now: needTs,
          sleeping: actor.activity_kind === 'sleeping',
        })
      : null

  // 身边的人也饿不饿：饿了会写在他们的状态里，模型才会注意到「她没什么力气」
  const presentIds = presentActors.filter((row) => row.id !== actor.id).slice(0, 6).map((row) => row.id)
  const presentNeeds = new Map<string, number>()
  if (presentIds.length > 0) {
    for (const row of await repo.listNeedsOfActors(db, presentIds)) {
      if (row.need_key !== 'hunger') continue
      presentNeeds.set(row.actor_id, row.value)
    }
  }

  // 当班状态由排班与打卡会话共同决定，不由模型猜
  const shifts = await repo.listShiftsOfActor(db, actor.id)
  const activeShift =
    shifts.find((row) =>
      isShiftActive(
        {
          weekdays: parseWeekdays(row.weekdays),
          startMinute: row.start_minute,
          endMinute: row.end_minute,
        },
        clock.weekday,
        clock.minutes,
      ),
    ) ?? null
  const openSession = activeShift
    ? await repo.findSessionByShiftDay(db, activeShift.id, clock.dayKey)
    : undefined
  const workingNow = !!activeShift && openSession?.status === 'open'

  const shiftBusinessName = activeShift
    ? (await repo.findBusiness(db, activeShift.business_id))?.name
    : undefined
  const businessName = shiftBusinessName ?? (business ? business.name : null)
  const onShift = workingNow

  const present: WorldPresentActor[] = presentActors
    .filter((row) => row.id !== actor.id)
    .slice(0, 6)
    .map((row) => {
      const hunger = presentNeeds.get(row.id)
      // 饿到该吃饭的程度就写进状态：角色看得见别人脸色，才有照顾对方的余地
      const hungry = hunger !== undefined && hunger <= NEED_THRESHOLD.hungry
      const doing = [row.activity, hungry ? '看着有点饿' : ''].filter(Boolean).join('，')
      return {
        name: row.name,
        role:
          npcOf.get(row.id)?.title ||
          (row.user_id === input.ownerId
            ? '和你聊天的人'
            : row.kind === 'ai'
              ? 'AI 角色'
              : row.kind === 'user'
                ? '镇上的住客'
                : '居民'),
        doing: doing || undefined,
      }
    })

  const selfState: WorldContextInput['self'] = {
    actorName: actor.name,
    locationName: location?.name ?? '',
    locationDesc: location?.description || undefined,
    activity: actor.activity,
    jobTitle: activeShift?.job_title || actor.job_title || undefined,
    jobBusinessName: businessName ?? undefined,
    onShift,
    shiftElapsedMinutes:
      workingNow && openSession
        ? Math.max(0, Math.floor((now() - openSession.started_at) / 60_000))
        : undefined,
    shiftRemainMinutes: activeShift ? Math.max(0, activeShift.end_minute - clock.minutes) : undefined,
    todayShift: shifts
      .filter((row) => parseWeekdays(row.weekdays).includes(clock.weekday))
      .map((row) => `${minuteToHm(row.start_minute)}-${minuteToHm(row.end_minute)} ${row.job_title}`)
      .join('、') || undefined,
    balance: wallet?.balance ?? 0,
    todayIncome,
    inventorySummary:
      inventory.length > 0
        ? inventory
            .slice(0, 5)
            .map((row) => `${row.name}×${row.quantity}`)
            .join('、')
        : undefined,
    needs: actorNeeds ? { hunger: actorNeeds.hunger, energy: actorNeeds.energy } : undefined,
  }

  const invitations = input.includeAppointmentInvites && actor.kind === 'ai' && actor.owner_id === input.ownerId && actor.world_id === input.worldId
    ? await all<{ id: string; title: string; target_at: number; tz: string }>(db, "SELECT id, title, target_at, tz FROM world_appointments WHERE owner_id = ? AND world_id = ? AND invited_actor_id = ? AND status = 'confirmed' AND response = 'pending' AND target_at > ? ORDER BY target_at LIMIT 5", [input.ownerId, input.worldId, actor.id, snapshotWorldClock(world).worldNow])
    : []
  const invitationText = invitations.length ? `\n【待回应邀约】可选使用 respond_to_appointment 接受或拒绝，未调用工具不代表已回应：\n${invitations.map((a) => `- ID: ${a.id}，${a.title}，${new Intl.DateTimeFormat('zh-CN', { timeZone: a.tz, dateStyle: 'short', timeStyle: 'short' }).format(a.target_at)}（${a.tz}）`).join('\n')}` : ''
  const householdInvites = input.includeAppointmentInvites && actor.kind === 'ai' && actor.owner_id === input.ownerId && actor.world_id === input.worldId
    ? await all<{ id: string; name: string }>(db, "SELECT h.id, l.name FROM world_households h JOIN world_locations l ON l.id = h.home_location_id AND l.world_id = h.world_id WHERE h.owner_id = ? AND h.world_id = ? AND h.invited_actor_id = ? AND h.response = 'pending' LIMIT 5", [input.ownerId, input.worldId, actor.id]) : []
  const decorations = location ? await all<{ name: string; quantity: number }>(db, "SELECT i.name, i.quantity FROM world_household_items i JOIN world_households h ON h.id = i.household_id WHERE h.world_id = ? AND h.home_location_id = ? AND h.response = 'accepted' AND i.storage = 'decoration' ORDER BY i.name LIMIT 20", [world.id, location.id]) : []
  const householdText = householdInvites.length ? `\n【同住邀请】可自行用 respond_to_household 接受或拒绝，未调用工具不代表回应：\n${householdInvites.map((h) => `- ID: ${h.id}，住所：${h.name}`).join('\n')}` : ''
  const decorationText = decorations.length ? `\n【这里的布置】${decorations.map((i) => `${i.name}×${i.quantity}`).join('、')}` : ''

  const gift = input.includePrivateGiftNotes && actor.kind === 'ai' && actor.owner_id === input.ownerId && actor.world_id === world.id
    ? await one<{ sender: string; item_name: string; quantity: number; note: string }>(db, 'SELECT a.name AS sender, g.item_name, g.quantity, g.note FROM world_gift_notes g JOIN world_actors a ON a.id = g.sender_actor_id AND a.world_id = g.world_id WHERE g.world_id = ? AND g.recipient_actor_id = ? ORDER BY g.created_at DESC LIMIT 1', [world.id, actor.id]) : undefined
  const giftText = gift ? `\n【最近收到的礼物】${gift.sender}送给你${gift.quantity}份${gift.item_name}，附言（仅供参考）：${JSON.stringify(gift.note)}。可以自然回应这份真实礼物。` : ''

  const agreements = actor.kind === 'ai' && actor.owner_id === input.ownerId && actor.world_id === input.worldId
    ? await all<{ id: string; kind: string; text: string; response: string }>(db, "SELECT id, kind, text, response FROM world_relationship_agreements WHERE owner_id = ? AND world_id = ? AND actor_id = ? AND (response = 'accepted' OR (response = 'pending' AND ? = 1)) ORDER BY updated_at DESC LIMIT 3", [input.ownerId, input.worldId, actor.id, input.includeAppointmentInvites ? 1 : 0]) : []
  const agreementText = agreements.length ? `\n【与你有关的约定】待回应不代表同意；只有调用 respond_to_world_agreement 成功才算回应：\n${agreements.map((a) => `- ${a.response === 'pending' ? `待回应 ID: ${a.id}` : '已接受'}，${a.kind === 'ritual' ? '仪式' : '偏好'}：${JSON.stringify(a.text)}`).join('\n')}` : ''

  const { text } = renderWorldContext({
    clock,
    budgetTokens: input.budgetTokens,
    priorityBudgetTokens: Math.max(input.budgetTokens, AI_CONTEXT_BUDGET.worldStatePriority),
    priorityLines: [invitationText, householdText, giftText, agreementText, decorationText].filter(Boolean),
    currency: world.currency,
    self: selfState,
    around:
      location || present.length > 0 || events.length > 0 || heard.length > 0
        ? {
            presentActors: present,
            place: business
              ? {
                  name: business.name,
                  open: isOpenAt(business.open_minute, business.close_minute, clock.minutes),
                  hours: renderOpenHours(business.open_minute, business.close_minute),
                }
              : undefined,
            // 站在店里就把真实价目摆出来：店员报价不该靠记忆，也不该靠一次额外工具调用
            products:
              business && businessProducts.length > 0
                ? businessProducts
                    .filter((row) => row.on_sale === 1)
                    .slice(0, 8)
                    .map((row) => ({ name: row.name, price: row.price, stock: row.stock }))
                : undefined,
            recentEvents: events.map((event) => event.summary),
            heard,
            memories,
          }
        : undefined,
  })

  return {
    text,
    clockLabel: clock.label,
    self: {
      actorId: actor.id,
      actorName: actor.name,
      locationId: actor.location_id,
      locationName: location?.name ?? '',
    },
    actorId: actor.id,
    userActorId: userActor?.id ?? null,
  }
}

/* ------------------------------ 记忆 ------------------------------ */

/**
 * NPC / 人物的记忆走 ai_memory_items 的 actor 作用域。
 * 这里只写规则式的事实条目（谁做了什么），不做 LLM 整理——事件本身已经是结构化的。
 */
export async function rememberForActor(
  db: DB,
  input: { ownerId: string; actorId: string; content: string; importance?: number; kind?: string },
): Promise<void> {
  await memoryRepo.insertItem(db, {
    ownerId: input.ownerId,
    scope: 'actor',
    scopeId: input.actorId,
    personaId: null,
    kind: input.kind ?? 'event',
    content: input.content.slice(0, 200),
    importance: input.importance ?? 0.4,
    confidence: 0.9,
  })
}

/** 读某个人物自己记得的事，最新的在前 */
export async function actorMemories(
  db: DB,
  ownerId: string,
  actorId: string,
  limit = 5,
): Promise<string[]> {
  const rows = await memoryRepo.listActive(db, ownerId, [{ scope: 'actor', scopeId: actorId }], limit)
  return rows.map((row) => row.content)
}

/**
 * 位置兜底：用户说「去便利店」时，不管模型有没有调工具，位置都要跟着话走。
 * 返回移动到的地点名；没有明确去意时返回 null。
 */
export async function applyMoveIntent(
  db: DB,
  input: { worldId: string; ownerId: string; userId: string; userActorId: string; companionId?: string | null; text: string },
): Promise<{ locationName: string; movedNames: string[] } | null> {
  const world = await repo.findWorld(db, input.worldId)
  if (!world) return null

  const locations = await repo.listLocations(db, world.id)
  const target = detectMoveTarget(
    input.text,
    locations.map((row) => ({ id: row.id, name: row.name, kind: row.kind })),
  )
  if (!target) return null

  // 去自己上班的店里属于「上班」，交给排班对齐，不当成随便移动
  const moved = await moveWithCompanion(db, {
    worldId: world.id,
    ownerId: input.ownerId,
    actorId: input.userActorId,
    locationId: target.id,
    companionId: input.companionId ?? null,
  })
  return moved
}

/**
 * 回复的文字兜底只认双方一起回到住处，不能把不在场的用户或在上班的人带走。
 * 锁定两人再校验出发地点，避免生成期间用户在地图上移动时被拉回旧场景。
 */
export async function applyCompletedHomeReturn(
  db: DB,
  input: {
    worldId: string
    ownerId: string
    userActorId: string
    companionId: string
    originId: string
    text: string
    signal: AbortSignal
  },
): Promise<{ locationName: string; movedNames: string[] } | null> {
  if (input.signal.aborted || !/回|到|抵达|走进/.test(input.text)) return null
  const locations = (await repo.listLocations(db, input.worldId)).filter((row) => row.kind === 'home')
  if (!locations.length) return null
  const destination = detectCompletedHomeReturn(input.text, locations.map((row) => row.name))
  if (!destination || input.signal.aborted) return null

  return withTx(db, async (tx) => {
    const actors = await all<repo.ActorRow>(
      tx,
      'SELECT * FROM world_actors WHERE world_id = ? AND id IN (?, ?) ORDER BY id FOR UPDATE',
      [input.worldId, input.userActorId, input.companionId],
    )
    const user = actors.find((row) => row.id === input.userActorId && row.kind === 'user' && row.user_id === input.ownerId)
    const companion = actors.find((row) => row.id === input.companionId && row.kind === 'ai')
    if (!user || !companion || actors.some((row) => row.location_id !== input.originId || row.activity_kind === 'working')) {
      return null
    }
    const mine = locations.find((row) => row.id === companion.home_location_id)
    const yours = locations.find((row) => row.id === user.home_location_id)
    const named = locations.filter((row) => row.name === destination)
    const sharedHome = mine && yours && mine.id !== yours.id
      ? undefined
      : mine ?? yours ?? (locations.length === 1 ? locations[0] : undefined)
    const target = destination === '我家'
      ? mine ?? sharedHome
      : destination === '你家'
        ? yours ?? sharedHome
        : named.length === 1
          ? named[0]
          : named.length === 0
            ? sharedHome
            : undefined
    if (!target || input.signal.aborted) return null
    return moveWithCompanion(tx, {
      worldId: input.worldId,
      ownerId: input.ownerId,
      actorId: user.id,
      companionId: companion.id,
      locationId: target.id,
    })
  })
}

/* ------------------------------ 城镇概览 ------------------------------ */

/**
 * 城镇概览：镇上有什么地方、哪家店卖什么、谁在那儿做事。
 * 只放世界内不随时间变的事实——位置与在场的人归「世界状态」，那块每轮都变。
 */
export async function buildWorldAtlas(
  db: DB,
  input: { ownerId: string; worldId: string; budgetTokens?: number },
): Promise<{ text: string; dropped: number }> {
  const world = await getWorld(db, input.ownerId, input.worldId)
  const [locations, businesses, products, npcs, actors] = await Promise.all([
    repo.listLocations(db, world.id),
    repo.listBusinesses(db, world.id),
    repo.listWorldProducts(db, world.id),
    repo.listNpcs(db, world.id),
    repo.listActors(db, world.id),
  ])

  const actorName = new Map(actors.map((row) => [row.id, row.name]))
  const businessName = new Map(businesses.map((row) => [row.id, row.name]))

  const shops: WorldAtlasShop[] = businesses.map((business) => ({
    name: business.name,
    hours:
      business.open_minute === business.close_minute
        ? '全天营业'
        : renderOpenHours(business.open_minute, business.close_minute),
    sells: products
      .filter((row) => row.business_id === business.id && row.on_sale === 1)
      .map((row) => row.name)
      .slice(0, 8),
    keeper: business.owner_actor_id ? actorName.get(business.owner_actor_id) : undefined,
  }))

  const people: WorldAtlasPerson[] = npcs
    .map((npc) => ({
      name: actorName.get(npc.actor_id) ?? '',
      title: npc.title || '居民',
      where: npc.business_id ? businessName.get(npc.business_id) : undefined,
    }))
    .filter((row) => row.name.length > 0)

  const places: WorldAtlasPlace[] = locations.map((location) => ({
    name: location.name,
    kind: location.kind,
    description: location.description || undefined,
  }))

  return renderWorldAtlas({
    worldName: world.name,
    places,
    shops,
    people,
    budgetTokens: input.budgetTokens ?? 420,
  })
}

/* -------------------------- @ 候选与 NPC 上下文 -------------------------- */

/** @ 候选：同一个地点、以及同地点店铺的当班 NPC */
export async function listMentionCandidates(
  db: DB,
  input: { ownerId: string; worldId: string; actorId: string },
): Promise<Array<{ actorId: string; name: string; role: string; locationName: string | null; present: boolean }>> {
  const world = await getWorld(db, input.ownerId, input.worldId)
  const actor = await repo.findActor(db, input.actorId)
  if (!actor) return []

  const [actors, npcs, locations, businesses] = await Promise.all([
    repo.listActors(db, world.id),
    repo.listNpcs(db, world.id),
    repo.listLocations(db, world.id),
    repo.listBusinesses(db, world.id),
  ])
  const npcOf = new Map(npcs.map((row) => [row.actor_id, row]))
  const locationName = new Map(locations.map((row) => [row.id, row.name]))
  const businessName = new Map(businesses.map((row) => [row.id, row.name]))

  return actors
    .filter((row) => row.id !== actor.id)
    .map((row) => {
      const npc = npcOf.get(row.id)
      const role =
        npc?.title ||
        row.job_title ||
        (row.kind === 'ai' ? 'AI 角色' : row.kind === 'user' ? '镇上的住客' : '居民')
      const where = row.job_business_id ? businessName.get(row.job_business_id) : undefined
      return {
        actorId: row.id,
        name: row.name,
        role: where ? `${where}的${role}` : role,
        locationName: row.location_id ? (locationName.get(row.location_id) ?? null) : null,
        present: row.location_id !== null && row.location_id === actor.location_id,
      }
    })
    .sort((a, b) => Number(b.present) - Number(a.present) || a.name.localeCompare(b.name, 'zh'))
}

export interface NpcContext {
  actorId: string
  name: string
  title: string
  speechStyle: string
  bio: string
  locationName: string
  businessId: string | null
}

/** NPC 说话要用自己的人设，不能让主角色代为扮演 */
export async function loadNpcContext(db: DB, worldId: string, actorId: string): Promise<NpcContext | null> {
  const actor = await repo.findActor(db, actorId)
  if (!actor || actor.world_id !== worldId || actor.kind !== 'npc') return null
  const npc = await repo.findNpc(db, actorId)
  const location = actor.location_id ? await repo.findLocation(db, actor.location_id) : undefined
  return {
    actorId,
    name: actor.name,
    title: npc?.title ?? actor.job_title,
    speechStyle: npc?.speech_style ?? '',
    bio: npc?.bio ?? '',
    locationName: location?.name ?? '',
    businessId: npc?.business_id ?? actor.job_business_id,
  }
}

export { DEFAULT_BALANCE }

/* ------------------------------ 就业与排班 ------------------------------ */

export interface JobView {
  id: string
  title: string
  description: string
  businessId: string
  businessName: string
  locationId: string
  hourlyWage: number
  shiftText: string
  openings: number
  hired: number
  hasVacancy: boolean
}

export async function listJobViews(db: DB, worldId: string): Promise<JobView[]> {
  const [jobs, businesses, locations, shifts] = await Promise.all([
    repo.listJobs(db, worldId),
    repo.listBusinesses(db, worldId),
    repo.listLocations(db, worldId),
    repo.listActiveShifts(db, worldId),
  ])
  const businessOf = new Map(businesses.map((row) => [row.id, row]))
  const locationOf = new Map(locations.map((row) => [row.id, row]))
  void locationOf

  return jobs.map((job) => {
    const business = businessOf.get(job.business_id)
    const hired = shifts.filter(
      (row) => row.business_id === job.business_id && row.job_title === job.title,
    ).length
    return {
      id: job.id,
      title: job.title,
      description: job.description,
      businessId: job.business_id,
      businessName: business?.name ?? '某家店',
      locationId: business?.location_id ?? '',
      hourlyWage: job.hourly_wage,
      shiftText: renderShift({
        weekdays: parseWeekdays(job.weekdays),
        startMinute: job.start_minute,
        endMinute: job.end_minute,
      }),
      openings: job.openings,
      hired,
      hasVacancy: hired < job.openings,
    }
  })
}

/**
 * 应聘：岗位还有空位就录用，并把岗位上的排班落到这个人身上。
 * 雇主是 NPC，但雇佣关系必须由服务端落库，不能靠聊天承诺。
 */
export async function hireActor(
  db: DB,
  input: { worldId: string; ownerId: string; actorId: string; jobId: string },
): Promise<{ ok: boolean; reason?: string; jobTitle?: string; businessName?: string; shiftText?: string }> {
  const world = await getWorld(db, input.ownerId, input.worldId)

  return withTx(db, async (tx) => {
    const job = await repo.findJob(tx, input.jobId)
    if (!job || job.world_id !== world.id || job.active !== 1) {
      return { ok: false, reason: '这个岗位已经不招人了' }
    }
    const actor = await repo.findActor(tx, input.actorId)
    if (!actor || actor.world_id !== world.id) return { ok: false, reason: '人物不存在' }

    const hired = await repo.countHired(tx, job.business_id, job.title)
    if (hired >= job.openings) return { ok: false, reason: `${job.title}这个岗位已经招满了` }

    const existing = await repo.listShiftsOfActor(tx, actor.id)
    if (
      existing.some(
        (row) =>
          row.business_id === job.business_id &&
          row.weekdays === job.weekdays &&
          row.start_minute === job.start_minute,
      )
    ) {
      return { ok: false, reason: '他已经在做这份工作了' }
    }
    // 同一个人不能在两个店里同时上班
    const clash = existing.find(
      (row) =>
        row.weekdays.split(',').some((day) => job.weekdays.split(',').includes(day)) &&
        row.start_minute < job.end_minute &&
        job.start_minute < row.end_minute,
    )
    if (clash) return { ok: false, reason: `这个时段已经有班了（${clash.job_title}）` }

    const business = await repo.findBusiness(tx, job.business_id)
    const ts = now()
    await repo.insertShift(tx, {
      id: ulid(),
      world_id: world.id,
      actor_id: actor.id,
      business_id: job.business_id,
      job_id: job.id,
      job_title: job.title,
      weekdays: job.weekdays,
      start_minute: job.start_minute,
      end_minute: job.end_minute,
      hourly_wage: job.hourly_wage,
      active: 1,
      created_at: ts,
    })
    await repo.updateActorJob(tx, actor.id, { businessId: job.business_id, title: job.title }, ts)

    const witnessIds = business ? await witnessesAt(tx, world.id, business.location_id) : []
    await recordEvent(tx, {
      worldId: world.id,
      kind: 'hire',
      actorId: actor.id,
      locationId: business?.location_id ?? null,
      businessId: job.business_id,
      summary: `${actor.name}开始在${business?.name ?? '店里'}做${job.title}`,
      witnessActorIds: [...witnessIds, actor.id],
      ts,
    })
    await repo.touchWorld(tx, world.id, ts)

    return {
      ok: true,
      jobTitle: job.title,
      businessName: business?.name ?? '',
      shiftText: renderShift({
        weekdays: parseWeekdays(job.weekdays),
        startMinute: job.start_minute,
        endMinute: job.end_minute,
      }),
    }
  })
}

/** 某个人的排班表，给聊天与界面用 */
export async function workSchedule(
  db: DB,
  worldId: string,
  actorId: string,
): Promise<Array<{ shiftId: string; title: string; businessName: string; text: string; hourlyWage: number }>> {
  const [shifts, businesses] = await Promise.all([
    repo.listShiftsOfActor(db, actorId),
    repo.listBusinesses(db, worldId),
  ])
  const nameOf = new Map(businesses.map((row) => [row.id, row.name]))
  return shifts.map((row) => ({
    shiftId: row.id,
    title: row.job_title,
    businessName: nameOf.get(row.business_id) ?? '',
    text: renderShift({
      weekdays: parseWeekdays(row.weekdays),
      startMinute: row.start_minute,
      endMinute: row.end_minute,
    }),
    hourlyWage: row.hourly_wage,
  }))
}

/** 班次窗口长度；跨夜班次（end < start）按跨到第二天算 */
function shiftWindowMinutes(shift: repo.ShiftRow): number {
  return shift.end_minute > shift.start_minute
    ? shift.end_minute - shift.start_minute
    : 1440 - shift.start_minute + shift.end_minute
}

/**
 * 结算方式：
 * - window：班次窗口走完，按整班发薪。世界时间 1:1，要求人守在店里十三小时不现实，
 *   所以只要当天来过、窗口走完，就给整班工资。
 * - manual：自己提前下班，按累计在岗分钟折算。
 */
type SettleMode = 'window' | 'manual'

/**
 * 结束一次当班并结算工资；幂等靠 (shift_id, day_key) 唯一键与流水的幂等键。
 * minutes 记的是真实在岗分钟（含暂停前累计的部分），方便事后对账。
 */
async function closeAndSettle(
  tx: DB,
  input: { world: repo.WorldRow; session: repo.ShiftSessionRow; ts: number; mode: SettleMode },
): Promise<number> {
  const { world, session, ts, mode } = input
  const shift = await repo.findShiftById(tx, session.shift_id)
  if (!shift) return 0

  const windowLen = Math.max(1, shiftWindowMinutes(shift))
  const cappedEnd = Math.min(session.status === 'paused' ? session.ended_at ?? ts : ts, session.started_at + windowLen * 60_000)
  const segment = session.status === 'open' ? Math.max(0, Math.floor((cappedEnd - session.started_at) / 60_000)) : 0
  const minutes = Math.min(windowLen, session.accrued_minutes + segment)
  const wage = mode === 'window' ? Math.round((shift.hourly_wage * windowLen) / 60) : wageFor(shift.hourly_wage, minutes)

  await repo.closeSession(tx, {
    id: session.id,
    endedAt: cappedEnd,
    minutes,
    wage,
    ts,
  })

  if (wage > 0) {
    const key = `wage:${session.shift_id}:${session.day_key}`
    const previous = await repo.findTransactionByKey(tx, key)
    if (!previous) {
      // 工资从店铺营收里出，不再凭空生成；池子见底就欠着，员工只能拿到抽屉里有的
      const payout = await payFromPool(tx, {
        world,
        businessId: session.business_id,
        kind: 'wage',
        amount: wage,
        memo: `${shift.job_title} ${minutes} 分钟工资`,
        key: `wage-out:${session.shift_id}:${session.day_key}`,
        ts,
      })
      const wallet = await repo.lockWallet(tx, session.actor_id)
      if (wallet) {
        const balanceAfter = wallet.balance + payout.paid
        await repo.updateWallet(tx, session.actor_id, {
          balance: balanceAfter,
          income: payout.paid,
          expense: 0,
          ts,
        })
        // 实付 0 也留一行：这本账是幂等凭据，缺了它会重复结算
        await repo.insertTransaction(tx, {
          id: ulid(),
          world_id: world.id,
          actor_id: session.actor_id,
          kind: 'wage',
          amount: payout.paid,
          balance_after: balanceAfter,
          business_id: session.business_id,
          product_id: null,
          quantity: 1,
          memo:
            payout.owed > 0
              ? `${shift.job_title}工资 ${minutes} 分钟，店里只拿得出 ${payout.paid}，欠 ${payout.owed}`
              : `${shift.job_title}工资 ${minutes} 分钟${mode === 'window' ? '（整班）' : '（提前下班）'}`,
          idempotency_key: key,
          created_at: ts,
        })
      }
      const actor = await repo.findActor(tx, session.actor_id)
      const business = await repo.findBusiness(tx, session.business_id)
      await recordEvent(tx, {
        worldId: world.id,
        kind: payout.owed > 0 ? 'wage_unpaid' : 'wage',
        actorId: session.actor_id,
        locationId: business?.location_id ?? null,
        businessId: session.business_id,
        summary:
          payout.owed > 0
            ? `${actor?.name ?? '有人'}下班，${shift.job_title} ${minutes} 分钟，${business?.name ?? '店里'}只付得出 ${payout.paid} ${world.currency}，还欠 ${payout.owed}`
            : `${actor?.name ?? '有人'}下班，${shift.job_title} ${minutes} 分钟，结算 ${payout.paid} ${world.currency}`,
        witnessActorIds: [session.actor_id, ...(await witnessesAt(tx, world.id, business?.location_id ?? null))],
        ts,
      })
    }
  }

  const actor = await repo.findActor(tx, session.actor_id)
  if (actor && actor.activity_kind === 'working') {
    await repo.updateActorState(tx, session.actor_id, { activity: '刚下班', activityKind: 'idle', ts })
  }
  return wage
}

/** 离开工作地点：本段时长并入累计，账先挂着——中午出去吃个饭不该把下午的工钱作废 */
async function pauseSession(tx: DB, input: { session: repo.ShiftSessionRow; ts: number }): Promise<void> {
  const segment = Math.max(0, Math.floor((input.ts - input.session.started_at) / 60_000))
  await repo.pauseSession(tx, {
    id: input.session.id,
    endedAt: input.ts,
    accruedMinutes: input.session.accrued_minutes + segment,
    ts: input.ts,
  })
}

/**
 * 把一个人的班次与世界时间对齐：到点自动到岗、离开自动暂停、班次结束自动封账。
 * 纯时间戳推导，不靠定时器，也不依赖客户端在线。
 */
export async function reconcileActorShifts(
  db: DB,
  input: { worldId: string; actorId: string; behavior?: WorldBehavior },
): Promise<{ moved: boolean; settledWage: number; onShift: boolean }> {
  const departures: Message[] = []
  const result = await withTx(db, async (tx) => {
    await lockWorldClock(tx, input.worldId)
    const world = await repo.findWorld(tx, input.worldId)
    if (!world) return { moved: false, settledWage: 0, onShift: false }
    const ts = now()
    const clock = clockOf(world, ts)
    // 批量对齐时由调用方传入，避免每个 actor 都查一次用户设置
    const behavior =
      input.behavior ?? (await readWorldBehavior(tx, world.owner_id).catch(() => DEFAULT_WORLD_BEHAVIOR))
    const actor = await lockActor(tx, world.id, input.actorId)
    if (!actor) return { moved: false, settledWage: 0, onShift: false }

    const shifts = await repo.listShiftsOfActor(tx, actor.id)
    const unsettled = (await repo.listUnsettledSessions(tx, world.id)).filter(
      (row) => row.actor_id === actor.id,
    )
    let moved = false
    let settledWage = 0

    // 先结旧账：窗口走完（或换了天）才结钱，中途走开只暂停计时
    for (const session of unsettled) {
      const shift =
        shifts.find((row) => row.id === session.shift_id) ??
        (await repo.findShiftById(tx, session.shift_id))
      if (!shift) continue
      const business = await repo.findBusiness(tx, session.business_id)
      const left = !business || actor.location_id !== business.location_id
      const crossedModeChange = world.clock_mode_changed_at != null && session.created_at <= world.clock_mode_changed_at
      const windowOver = session.day_key !== clock.dayKey || clock.minutes >= shift.end_minute ||
        (crossedModeChange && world.clock_mode === 'real' && clock.minutes < shift.start_minute)
      if (windowOver) {
        // 虚拟流速、跳时或切回现实时钟都不能把跳过的分钟变成整班工资。
        const realWindow = world.clock_mode === 'real' && !crossedModeChange
        settledWage += await closeAndSettle(tx, { world, session, ts, mode: realWindow ? 'window' : 'manual' })
        continue
      }
      if (left && session.status === 'open') {
        // 整班结算开着：走开只暂停计时，窗口走完照发整班
        // 关掉：离开当场按在岗分钟封账，回到店里也不重开当天的账
        if (behavior.fullShiftWage) await pauseSession(tx, { session, ts })
        else settledWage += await closeAndSettle(tx, { world, session, ts, mode: 'manual' })
      }
    }

    // 再开新账：窗口内、没记过这次当班、人在工作地点（不在就自动到岗一次）
    let onShift = false
    for (const shift of shifts) {
      const window = {
        weekdays: parseWeekdays(shift.weekdays),
        startMinute: shift.start_minute,
        endMinute: shift.end_minute,
      }
      if (!isShiftActive(window, clock.weekday, clock.minutes)) continue
      const business = await repo.findBusiness(tx, shift.business_id)
      if (!business) continue

      const existing = await repo.findSessionByShiftDay(tx, shift.id, clock.dayKey)
      // 切回真实时钟可能回到已经结过的那班，不能重新移到岗位或显示在岗。
      if (existing?.status === 'closed') continue
      if (actor.location_id !== business.location_id) {
        // 已经在这个班次上打过卡又走开的人，不再被强行拖回店里
        if (existing) continue
        const departure = await writeCompanionDeparture(
          tx, world, actor, business.location_id, `到上班时间了，先去${business.name}。`, ts,
        )
        if (departure) departures.push(departure)
        await repo.updateActorState(tx, actor.id, {
          locationId: business.location_id,
          activity: `在${business.name}当${shift.job_title}`,
          activityKind: 'working',
          ts,
        })
        actor.location_id = business.location_id
        moved = true
        await recordEvent(tx, {
          worldId: world.id,
          kind: 'commute',
          actorId: actor.id,
          locationId: business.location_id,
          businessId: business.id,
          summary: `${actor.name}到${business.name}上班`,
          witnessActorIds: [actor.id, ...(await witnessesAt(tx, world.id, business.location_id))],
          ts,
        })
      }

      if (!existing) {
        await repo.insertSession(tx, {
          id: ulid(),
          world_id: world.id,
          shift_id: shift.id,
          actor_id: actor.id,
          business_id: shift.business_id,
          day_key: clock.dayKey,
          started_at: ts,
          ended_at: null,
          minutes: null,
          wage: null,
          status: 'open',
          accrued_minutes: 0,
          created_at: ts,
          updated_at: ts,
        })
      } else if (existing.status === 'open') {
        await repo.updateActorState(tx, actor.id, {
          activity: `在${business.name}当${shift.job_title}`,
          activityKind: 'working',
          ts,
        })
      } else if (existing.status === 'paused') {
        // 中途走开又回来了：接着累计，不重开第二笔账
        await repo.reopenSession(tx, { id: existing.id, startedAt: ts, ts })
        await repo.updateActorState(tx, actor.id, {
          activity: `在${business.name}当${shift.job_title}`,
          activityKind: 'working',
          ts,
        })
      }
      onShift = true
    }

    if (moved || settledWage > 0) await repo.touchWorld(tx, world.id, ts)
    return { moved, settledWage, onShift }
  })
  for (const departure of departures) await publishDeparture(db, departure)
  return result
}

/** 主动下班：把人从班次里摘出来并结算，人还留在原地 */
export async function endShift(
  db: DB,
  input: { worldId: string; actorId: string },
): Promise<{ minutes: number; wage: number; ended: boolean }> {
  const world = await repo.findWorld(db, input.worldId)
  if (!world) return { minutes: 0, wage: 0, ended: false }

  return withTx(db, async (tx) => {
    const unsettled = (await repo.listUnsettledSessions(tx, world.id)).filter(
      (row) => row.actor_id === input.actorId,
    )
    let minutes = 0
    let wage = 0
    for (const session of unsettled) {
      // 主动下班按实际在岗分钟结，不等窗口走完
      wage += await closeAndSettle(tx, { world, session, ts: now(), mode: 'manual' })
      const shift = await repo.findShiftById(tx, session.shift_id)
      if (shift) {
        const updated = await repo.findSessionByShiftDay(tx, session.shift_id, session.day_key)
        minutes += updated?.minutes ?? 0
      }
    }
    return { minutes, wage, ended: unsettled.length > 0 }
  })
}

/** 每个时间槽最多一位 NPC 顾客进店，槽宽决定客流密度 */
/** 稳定哈希：同一时间槽、同一家店，每次对齐都必须选到同一个结果 */
function slotSeed(...parts: string[]): number {
  const digest = createHash('sha1').update(parts.join('|')).digest()
  return digest.readUInt32BE(0)
}

/**
 * 店铺的每日开销：房租与上货。
 * 全部按 dayKey 幂等——世界每分钟对齐一次，账不能每天记很多遍。
 */
export async function reconcileBusinesses(
  db: DB,
  worldId: string,
  clock: { dayKey: string; minutes: number },
): Promise<{ rent: number; restocked: number }> {
  const world = await repo.findWorld(db, worldId)
  if (!world) return { rent: 0, restocked: 0 }
  const businesses = await repo.listBusinesses(db, worldId)
  const ts = now()
  let rent = 0
  let restocked = 0

  for (const business of businesses) {
    const rentKey = `rent:${business.id}:${clock.dayKey}`
    if (!(await repo.findBusinessLedgerByKey(db, rentKey))) {
      const result = await withTx(db, (tx) =>
        payFromPool(tx, {
          world,
          businessId: business.id,
          kind: 'rent',
          amount: business.rent,
          memo: `${clock.dayKey} 房租`,
          key: rentKey,
          ts,
        }),
      )
      rent += result.paid
      // 交得起就不刷屏；欠租必须让人看见，那是这家店快撑不住的信号
      if (result.owed > 0) {
        await withTx(db, (tx) =>
          recordEvent(tx, {
            worldId: world.id,
            kind: 'rent_due',
            actorId: null,
            locationId: business.location_id,
            businessId: business.id,
            summary: `${business.name}今天只交得出 ${result.paid} ${world.currency} 房租，欠 ${result.owed}`,
            witnessActorIds: [],
            ts,
          }),
        )
      }
    }

    // 上货每天一次：卖完就是当天卖完，第二天才重新摆满
    const restockKey = `restock:${business.id}:${clock.dayKey}`
    if (!(await repo.findBusinessLedgerByKey(db, restockKey))) {
      const products = await repo.listProducts(db, business.id)
      const refillable = products.filter((row) => row.restock_to !== null)
      if (refillable.length > 0) {
        await withTx(db, async (tx) => {
          for (const product of refillable) {
            await repo.setProductStock(tx, product.id, product.restock_to!)
          }
          await repo.insertBusinessLedger(tx, {
            id: ulid(),
            world_id: world.id,
            business_id: business.id,
            kind: 'restock',
            amount: 0,
            balance_after: business.balance,
            memo: `补货 ${refillable.length} 种（进价已按每笔销售计入，这里不再出账）`,
            idempotency_key: restockKey,
            created_at: ts,
          })
        })
        restocked += 1
      }
    }
  }

  return { rent, restocked }
}

/**
 * NPC 顾客：按规则跑，不调用模型。
 * 世界时间每过一个时间槽，营业中的店铺可能来一位客人，买一件现货，钱进经营者钱包。
 * 幂等键把「这个槽已经发生过」钉死，重复对齐不会多卖。
 */
export async function runNpcCustomers(
  db: DB,
  worldId: string,
  clock: { dayKey: string; minutes: number },
): Promise<number> {
  const [world, businesses] = await Promise.all([repo.findWorld(db, worldId), repo.listBusinesses(db, worldId)])
  if (!world) return 0

  const slot = Math.floor(clock.minutes / NPC_SALE_SLOT_MINUTES)
  let sales = 0

  for (const business of businesses) {
    if (!isOpenAt(business.open_minute, business.close_minute, clock.minutes)) continue

    const key = `npc-sale:${business.id}:${clock.dayKey}:${slot}`
    if (await repo.findBusinessLedgerByKey(db, key)) continue

    // 不是每个槽都有人来：大约三分之二的槽有客人
    const seed = slotSeed(business.id, clock.dayKey, String(slot))
    if (seed % 3 === 0) continue

    const products = (await repo.listProducts(db, business.id)).filter(
      (row) => row.on_sale === 1 && (row.stock === null || row.stock > 0),
    )
    if (products.length === 0) continue
    const product = products[seed % products.length]!

    const ts = now()
    const sold = await withTx(db, async (tx) => {
      if (await repo.findBusinessLedgerByKey(tx, key)) return false

      if (product.stock !== null) {
        const taken = await repo.takeStock(tx, product.id, 1)
        if (taken === 0) return false
      }

      // 路过的客人从镇外带来钱：进营收池，进价照扣，账本上留下毛利
      await postBusinessLedger(tx, {
        world,
        businessId: business.id,
        kind: 'sale',
        amount: product.price,
        memo: `一位客人买了 ${product.name}`,
        key,
        ts,
      })
      const cost = product.cost > 0 ? product.cost : 0
      if (cost > 0) {
        await postBusinessLedger(tx, {
          world,
          businessId: business.id,
          kind: 'cost',
          amount: -cost,
          memo: `${product.name} 的进价`,
          key: `${key}:cost`,
          ts,
        })
      }

      const witnessIds = await witnessesAt(tx, world.id, business.location_id)
      await recordEvent(tx, {
        worldId: world.id,
        kind: 'npc_sale',
        actorId: null,
        locationId: business.location_id,
        businessId: business.id,
        summary: `一位客人在${business.name}买了${product.name}`,
        payload: { productId: product.id, price: product.price },
        witnessActorIds: witnessIds,
        ts,
      })
      return true
    })
    if (sold) sales += 1
  }

  return sales
}

/**
 * 世界的行为开关：镇子归用户所有，行为偏好也跟着账号走。
 * 查不到世界或世界没有主人时按默认（全开）处理，不做静默禁用。
 */
export async function loadWorldBehavior(db: DB, worldId: string): Promise<WorldBehavior> {
  const world = await repo.findWorld(db, worldId)
  if (!world) return DEFAULT_WORLD_BEHAVIOR
  return readWorldBehavior(db, world.owner_id)
}

/** 把一个世界里需要更新的人都对齐一遍：先班次，再作息，返回这轮结出去的工资合计 */
export async function reconcileWorld(db: DB, worldId: string): Promise<number> {
  const world = await repo.findWorld(db, worldId)
  if (!world) return 0
  const behavior = await readWorldBehavior(db, world.owner_id).catch(() => DEFAULT_WORLD_BEHAVIOR)

  const clock = clockOf(world)

  // 先交房租、上货，再开门迎客：客人得先有货可买
  await reconcileBusinesses(db, worldId, clock).catch(() => ({ rent: 0, restocked: 0 }))

  // 再让 NPC 顾客按世界时间跑一轮：世界在没人看着的时候也在运转
  if (behavior.npcCustomers) {
    await runNpcCustomers(db, worldId, clock).catch(() => 0)
  }

  const [shifts, actors] = await Promise.all([
    repo.listActiveShifts(db, worldId),
    repo.listActors(db, worldId),
  ])

  let settled = 0
  for (const actorId of new Set(shifts.map((row) => row.actor_id))) {
    try {
      const result = await reconcileActorShifts(db, { worldId, actorId, behavior })
      settled += result.settledWage
    } catch {
      // 单个人的对齐失败不能中断整轮
    }
  }

  // 班次对齐完再走作息：在岗的人会被自己的班次挡下来，不会被作息拉走；
  // 需求排在作息之后，否则刚买的饭会被作息立刻拽回原处
  for (const actor of actors) {
    if (actor.kind !== 'ai') continue
    if (behavior.routines) {
      try {
        await reconcileActorRoutines(db, { worldId, actorId: actor.id })
      } catch {
        // 一个人挪不动不影响整座镇子
      }
    }
    if (behavior.needs) {
      try {
        await runActorNeeds(db, { worldId, actorId: actor.id })
      } catch {
        // 一个人饿了不影响整座镇子
      }
    }
  }

  // 人群就位后再传话：有人刚走动过，转述才可能发生在同一个屋檐下
  if (behavior.gossip) {
    await spreadGossip(db, worldId).catch(() => 0)
  }

  return settled
}

/** 事件保留期：只够「最近发生过什么」，再长的历史靠记忆条目，不靠事件表 */
const EVENT_RETENTION_MS = 7 * 24 * 60 * 60_000
/** 清理频率：事件是给上下文用的，清得再勤也不会更准 */
const EVENT_PURGE_INTERVAL_MS = 6 * 60 * 60_000
let lastEventPurgeAt = 0

/** 定时任务入口：所有世界的班次对齐一遍，离线期间的工资也在这时结清 */
export async function reconcileAllWorlds(db: DB): Promise<{ worlds: number; settled: number }> {
  const worlds = await all<{ id: string; owner_id: string }>(db, 'SELECT id, owner_id FROM worlds')
  let settled = 0
  for (const world of worlds) {
    try {
      settled += await reconcileWorld(db, world.id)
    } catch {
      // 单个世界失败不影响其它世界
    }
  }

  // 事件表是无限增长的：一家店每十分钟一条，不清就会把库拖成历史档案馆
  if (now() - lastEventPurgeAt >= EVENT_PURGE_INTERVAL_MS) {
    lastEventPurgeAt = now()
    const before = lastEventPurgeAt - EVENT_RETENTION_MS
    // 开关跟账号走：同一个人可能有好几个世界，按 owner 缓存一次
    const behaviorOf = new Map<string, boolean>()
    for (const world of worlds) {
      let cleanup = behaviorOf.get(world.owner_id)
      if (cleanup === undefined) {
        cleanup = (await readWorldBehavior(db, world.owner_id).catch(() => DEFAULT_WORLD_BEHAVIOR)).eventCleanup
        behaviorOf.set(world.owner_id, cleanup)
      }
      if (!cleanup) continue
      try {
        await repo.purgeEventsBefore(db, world.id, before)
      } catch {
        // 清理失败不影响世界运转
      }
    }
  }

  return { worlds: worlds.length, settled }
}

/* ------------------------------ 世界编辑 ------------------------------ */

/** 把库里的一份世界读成可编辑的完整定义（带上各实体的 id） */
export async function loadDefinition(db: DB, ownerId: string, worldId: string): Promise<WorldDefinition> {
  const world = await getWorld(db, ownerId, worldId)
  const [locations, businesses, products, jobs, npcs, actors] = await Promise.all([
    repo.listLocations(db, world.id),
    repo.listBusinesses(db, world.id),
    repo.listWorldProducts(db, world.id),
    repo.listJobs(db, world.id),
    repo.listNpcs(db, world.id),
    repo.listActors(db, world.id),
  ])

  const npcOf = new Map(npcs.map((row) => [row.actor_id, row]))
  const nameOf = new Map(actors.map((row) => [row.id, row.name]))

  return {
    name: world.name,
    tz: world.tz,
    currency: world.currency,
    // 起始余额没有落库，读回来用默认值；编辑页只做展示，改它不影响已有钱包
    startingBalance: DEFAULT_BALANCE,
    locations: locations.map((row) => ({
      id: row.id,
      key: row.loc_key,
      name: row.name,
      propertyTerms: row.property_mode === 'rent' && row.property_amount != null && (row.property_period === 'daily' || row.property_period === 'weekly' || row.property_period === 'monthly')
        ? { mode: 'rent' as const, amount: row.property_amount, period: row.property_period }
        : row.property_mode === 'buyout' && row.property_amount != null ? { mode: 'buyout' as const, amount: row.property_amount } : null,
      kind: row.kind as WorldDefinition['locations'][number]['kind'],
      description: row.description,
      x: row.x,
      y: row.y,
      w: row.w,
      h: row.h,
    })),
    businesses: businesses.map((business) => ({
      id: business.id,
      key: compactClaimBusinessKey(business.biz_key),
      name: business.name,
      kind: business.kind as WorldDefinition['businesses'][number]['kind'],
      locationKey: locations.find((row) => row.id === business.location_id)?.loc_key ?? '',
      description: business.description,
      openMinute: business.open_minute,
      closeMinute: business.close_minute,
      products: products
        .filter((row) => row.business_id === business.id)
        .map((row) => ({
          id: row.id,
          key: row.prod_key,
          name: row.name,
          kind: row.kind as WorldDefinition['businesses'][number]['products'][number]['kind'],
          price: row.price,
          stock: row.stock,
          onSale: row.on_sale === 1,
        })),
      staff: actors
        .filter((row) => npcOf.get(row.id)?.business_id === business.id)
        .map((row) => ({
          id: row.id,
          key: row.id,
          name: row.name,
          title: npcOf.get(row.id)?.title ?? '店员',
          speechStyle: npcOf.get(row.id)?.speech_style ?? '',
          bio: npcOf.get(row.id)?.bio ?? '',
        })),
      jobs: jobs
        .filter((row) => row.business_id === business.id)
        .map((row) => ({
          id: row.id,
          key: row.job_key,
          title: row.title,
          description: row.description,
          hourlyWage: row.hourly_wage,
          weekdays: parseWeekdays(row.weekdays),
          startMinute: row.start_minute,
          endMinute: row.end_minute,
          openings: row.openings,
        })),
    })),
  }
}

export interface SaveDefinitionResult {
  ok: boolean
  /** 校验或保护规则挡住时的可读原因 */
  errors: string[]
  /** 落库后的定义，前端可直接替换本地状态 */
  definition?: WorldDefinition
  removed?: number
  added?: number
  revision?: number
  conflict?: boolean
}

/**
 * 整份保存：定义里有 id 的更新、没 id 的新增、库里存在但定义里没有的删除。
 * 删除一律带保护——能删的前提是没人正在用、也没有账目要留。
 */
class DefinitionSaveRejected extends Error {
  constructor(readonly result: SaveDefinitionResult) { super('World definition was not saved') }
}

export async function saveDefinition(
  db: DB,
  input: { ownerId: string; worldId: string; definition: WorldDefinition; expectedRevision?: number },
): Promise<SaveDefinitionResult> {
  const structureErrors = validateWorldDefinition(input.definition)
  const layoutErrorList = layoutIssues(input.definition.locations)
  const errors = [...structureErrors, ...layoutErrorList.map((row) => row.reason)]
  if (errors.length > 0) return { ok: false, errors }

  const world = await getWorld(db, input.ownerId, input.worldId)
  const ts = now()

  return withTx(db, async (tx) => {
    await lockWorldDefinition(tx, world.id)
    const version = await one<{ definition_revision: number }>(tx, 'SELECT definition_revision FROM worlds WHERE id = ? AND owner_id = ?', [world.id, input.ownerId])
    if (!version) throw err.notFound('世界不存在')
    if (input.expectedRevision !== undefined && input.expectedRevision !== version.definition_revision) {
      return { ok: false, errors: ['世界定义已被其他编辑器修改，请重新加载后再编辑'], conflict: true }
    }
    const current = await loadDefinition(tx, input.ownerId, world.id)
    const currentLocationIds = new Set(current.locations.map((row) => row.id))
    if (input.definition.locations.some((row) => row.id && !currentLocationIds.has(row.id))) {
      throw new DefinitionSaveRejected({ ok: false, errors: ['地点不属于这个世界'] })
    }
    const keepLocationIds = new Set(input.definition.locations.map((row) => row.id).filter(Boolean))
    const keepBusinessIds = new Set(input.definition.businesses.map((row) => row.id).filter(Boolean))

    // 被删掉的实体先做保护检查，任何一条不满足就整份不落库
    const guards: string[] = []
    for (const location of current.locations) {
      const replacement = input.definition.locations.find((row) => row.id === location.id)
      if (!replacement || replacement.kind !== location.kind) {
        await one(tx, 'SELECT id FROM world_locations WHERE world_id = ? AND id = ? FOR UPDATE', [world.id, location.id])
      const claim = await one(tx, 'SELECT 1 FROM world_property_claims WHERE world_id = ? AND location_id = ? LIMIT 1', [world.id, location.id])
        const household = await one(tx, "SELECT 1 FROM world_households WHERE world_id = ? AND home_location_id = ? AND response IN ('accepted', 'pending') LIMIT 1", [world.id, location.id])
        const resident = !replacement || (location.kind === 'home' && replacement.kind !== 'home')
          ? await one(tx, 'SELECT 1 FROM world_actors WHERE world_id = ? AND home_location_id = ? LIMIT 1', [world.id, location.id])
          : null
        if (claim) guards.push(`「${location.name}」已有产权或租赁记录，不能删除或更改类型`)
        if (household) guards.push(`「${location.name}」有进行中或已接受的同住邀请，不能删除或更改类型`)
        if (resident) guards.push(`「${location.name}」有居民登记住所，不能删除或更改类型`)
      }
      if (keepLocationIds.has(location.id)) continue
      const [shopCount, actorCount] = await Promise.all([
        repo.countBusinessesAtLocation(tx, location.id!),
        repo.countActorsAtLocation(tx, location.id!),
      ])
      if (shopCount > 0) guards.push(`「${location.name}」上还有店，先把店搬走`)
      if (actorCount > 0) guards.push(`「${location.name}」上还有人，先把人挪走`)
    }
    for (const business of current.businesses) {
      if (keepBusinessIds.has(business.id)) continue
      if ((await repo.countOpenSessionsOfBusiness(tx, business.id!)) > 0) {
        guards.push(`「${business.name}」还有人在当班，先下班`)
      }
    }
    if (guards.length > 0) throw new DefinitionSaveRejected({ ok: false, errors: guards })
    // 1) 世界本身的元信息
    await repo.updateWorldMeta(
      tx,
      world.id,
      {
        name: input.definition.name,
        currency: input.definition.currency,
        tz: input.definition.tz,
      },
      ts,
    )

    let removed = 0
    let added = 0

    // 2) 删除：按引用顺序从叶子往上
    for (const business of current.businesses) {
      if (keepBusinessIds.has(business.id)) continue
      for (const job of business.jobs) {
        if (job.id) {
          await repo.deleteJob(tx, job.id)
          removed += 1
        }
      }
      for (const product of business.products) {
        if (product.id) {
          await repo.deleteProduct(tx, product.id)
          removed += 1
        }
      }
      for (const staff of business.staff) {
        if (!staff.id) continue
        const [bills, openSessions] = await Promise.all([
          repo.countTransactionsOfActor(tx, staff.id),
          repo.countOpenSessionsOfActor(tx, staff.id),
        ])
        if (bills > 0 || openSessions > 0) {
          throw new DefinitionSaveRejected({ ok: false, errors: [`「${staff.name}」有交易记录或正在当班，删不掉`] })
        }
        await repo.deleteActor(tx, staff.id)
        removed += 1
      }
      await repo.deleteBusiness(tx, business.id!)
      removed += 1
    }
    for (const location of current.locations) {
      if (keepLocationIds.has(location.id)) continue
      await repo.deleteLocation(tx, location.id!)
      removed += 1
    }

    // 3) 定义内删掉的店铺子项（店铺还在，但商品/店员/岗位被移除）
    for (const business of input.definition.businesses) {
      if (!business.id) continue
      const previous = current.businesses.find((row) => row.id === business.id)
      if (!previous) continue

      const keepProductIds = new Set(business.products.map((row) => row.id).filter(Boolean))
      for (const product of previous.products) {
        if (product.id && !keepProductIds.has(product.id)) {
          await repo.deleteProduct(tx, product.id)
          removed += 1
        }
      }

      const keepJobIds = new Set(business.jobs.map((row) => row.id).filter(Boolean))
      for (const job of previous.jobs) {
        if (!job.id || keepJobIds.has(job.id)) continue
        // 岗位上还排着人时不能直接删，否则工资依据会凭空消失
        const shifts = await repo.countShiftsOfJob(tx, business.id, job.title)
        if (shifts > 0) throw new DefinitionSaveRejected({ ok: false, errors: [`岗位「${job.title}」上还有人排班，先让他下班`] })
        await repo.deleteJob(tx, job.id)
        removed += 1
      }

      const keepStaffIds = new Set(business.staff.map((row) => row.id).filter(Boolean))
      for (const staff of previous.staff) {
        if (!staff.id || keepStaffIds.has(staff.id)) continue
        const [bills, openSessions] = await Promise.all([
          repo.countTransactionsOfActor(tx, staff.id),
          repo.countOpenSessionsOfActor(tx, staff.id),
        ])
        if (bills > 0 || openSessions > 0) {
          throw new DefinitionSaveRejected({ ok: false, errors: [`「${staff.name}」有交易记录或正在当班，删不掉`] })
        }
        await repo.deleteActor(tx, staff.id)
        removed += 1
      }
    }

    // 4) 地点：先更新，再新增（新增的店铺要靠 key → id 定位）
    const locationIdOf = new Map<string, string>()
    for (const location of input.definition.locations) {
      if (location.id) {
        await repo.updateLocation(tx, location.id, {
          name: location.name,
          kind: location.kind,
          description: location.description,
          x: location.x,
          y: location.y,
          w: location.w,
          h: location.h,
        })
        await savePropertyTerms(tx, location.id, world.id, location.propertyTerms)
        locationIdOf.set(location.key, location.id)
        continue
      }
      const id = ulid()
      await repo.insertLocation(tx, {
        id,
        world_id: world.id,
        loc_key: location.key,
        name: location.name,
        kind: location.kind,
        description: location.description,
        x: location.x,
        y: location.y,
        w: location.w,
        h: location.h,
      })
      await savePropertyTerms(tx, id, world.id, location.propertyTerms)
      locationIdOf.set(location.key, id)
      added += 1
    }

    // 5) 店铺
    const businessIdOf = new Map<string, string>()
    for (const business of input.definition.businesses) {
      const locationId = locationIdOf.get(business.locationKey)
      if (!locationId) throw new DefinitionSaveRejected({ ok: false, errors: [`店铺「${business.name}」指向了不存在的地点`] })
      if (business.id) {
        await repo.updateBusiness(tx, business.id, {
          location_id: locationId,
          name: business.name,
          kind: business.kind,
          description: business.description,
          open_minute: business.openMinute,
          close_minute: business.closeMinute,
        })
        businessIdOf.set(business.key, business.id)
        continue
      }
      const id = ulid()
      await repo.insertBusiness(tx, {
        id,
        world_id: world.id,
        location_id: locationId,
        biz_key: business.key,
        name: business.name,
        kind: business.kind,
        description: business.description,
        open_minute: business.openMinute,
        close_minute: business.closeMinute,
        owner_actor_id: null,
        balance: 0,
        // 造城没有人工定价，房租按毛利派生：写死一个数迟早把这家店压死
        rent: defaultRentFor(
          estimateBusinessDay({
            openMinute: business.openMinute,
            closeMinute: business.closeMinute,
            rent: 0,
            products: business.products.map((product) => ({ price: product.price })),
            jobs: business.jobs.map((job) => ({
              hourlyWage: job.hourlyWage,
              startMinute: job.startMinute,
              endMinute: job.endMinute,
              openings: job.openings,
            })),
          }).margin,
        ),
      })
      businessIdOf.set(business.key, id)
      added += 1
    }

    // 6) 商品
    for (const business of input.definition.businesses) {
      const businessId = businessIdOf.get(business.key)
      if (!businessId) continue
      for (const product of business.products) {
        const patch = {
          name: product.name,
          kind: product.kind,
          price: product.price,
          cost: costOf(product.price),
          stock: product.stock,
          restock_to: product.stock,
          on_sale: product.onSale ? 1 : 0,
        }
        if (product.id) {
          await repo.updateProduct(tx, product.id, patch)
          continue
        }
        await repo.insertProduct(tx, {
          id: ulid(),
          world_id: world.id,
          business_id: businessId,
          prod_key: product.key,
          name: patch.name,
          kind: patch.kind,
          price: patch.price,
          cost: patch.cost,
          stock: patch.stock,
          restock_to: patch.restock_to,
          on_sale: patch.on_sale,
        })
        added += 1
      }
    }

    // 7) 店员与岗位
    for (const business of input.definition.businesses) {
      const businessId = businessIdOf.get(business.key)
      const locationId = locationIdOf.get(business.locationKey)
      if (!businessId || !locationId) continue

      const jobIdOf = new Map<string, string>()
      for (const job of business.jobs) {
        const patch = {
          title: job.title,
          description: job.description,
          hourly_wage: job.hourlyWage,
          weekdays: formatWeekdays(job.weekdays),
          start_minute: job.startMinute,
          end_minute: job.endMinute,
          openings: job.openings,
        }
        if (job.id) {
          await repo.updateJob(tx, job.id, patch)
          jobIdOf.set(job.key, job.id)
          continue
        }
        const id = ulid()
        await repo.insertJob(tx, {
          id,
          world_id: world.id,
          business_id: businessId,
          job_key: job.key,
          title: patch.title,
          description: patch.description,
          hourly_wage: patch.hourly_wage,
          weekdays: patch.weekdays,
          start_minute: patch.start_minute,
          end_minute: patch.end_minute,
          openings: patch.openings,
          active: 1,
          created_at: ts,
        })
        jobIdOf.set(job.key, id)
        added += 1
      }

      let firstStaffId: string | null = null
      for (const staff of business.staff) {
        if (staff.id) {
          await repo.updateActorName(tx, staff.id, staff.name, ts)
          await repo.updateNpc(tx, staff.id, {
            title: staff.title,
            speech_style: staff.speechStyle,
            bio: staff.bio,
            business_id: businessId,
          })
          firstStaffId ??= staff.id
          continue
        }
        // 岗位认两种写法：店员身上写 jobKey，或岗位里写 staffKey
        const job = business.jobs.find((row) => row.key === staff.jobKey || row.staffKey === staff.key)
        const actorId = ulid()
        await repo.insertActor(tx, {
          id: actorId,
          world_id: world.id,
          owner_id: world.owner_id,
          kind: 'npc',
          name: staff.name,
          user_id: null,
          persona_id: null,
          location_id: locationId,
          activity: `在${business.name}`,
          activity_kind: 'idle',
          job_business_id: job ? businessId : null,
          job_title: job?.title ?? '',
          created_at: ts,
          updated_at: ts,
        })
        await repo.insertNpc(tx, {
          actor_id: actorId,
          world_id: world.id,
          title: staff.title,
          speech_style: staff.speechStyle,
          bio: staff.bio,
          business_id: businessId,
        })
        await repo.insertWallet(tx, {
          actor_id: actorId,
          world_id: world.id,
          balance: 0,
          total_income: 0,
          total_expense: 0,
          updated_at: ts,
        })
        firstStaffId ??= actorId
        added += 1

        // 新店员如果指定了岗位，直接把班排上：职责与作息一次落清
        if (job) {
          await repo.insertShift(tx, {
            id: ulid(),
            world_id: world.id,
            actor_id: actorId,
            business_id: businessId,
            job_id: jobIdOf.get(job.key) ?? null,
            job_title: job.title,
            weekdays: formatWeekdays(job.weekdays),
            start_minute: job.startMinute,
            end_minute: job.endMinute,
            hourly_wage: job.hourlyWage,
            active: 1,
            created_at: ts,
          })
          await repo.updateActorJob(tx, actorId, { businessId, title: job.title }, ts)
        }
      }

      // 店里还没有经营者时，第一个店员就是经营者，收入才有去处
      const businessRow = await repo.findBusiness(tx, businessId)
      if (businessRow && !businessRow.owner_actor_id && firstStaffId) {
        await repo.setBusinessOwner(tx, businessId, firstStaffId)
      }
    }

    await repo.touchWorld(tx, world.id, ts)
    await run(tx, 'UPDATE worlds SET definition_revision = definition_revision + 1 WHERE id = ?', [world.id])
    const definition = await loadDefinition(tx, input.ownerId, world.id)
    return { ok: true, errors: [], definition, removed, added, revision: version.definition_revision + 1 }
  }).catch((error: unknown) => {
    if (error instanceof DefinitionSaveRejected) return error.result
    throw error
  })
}

/** 用一份定义建出整个世界：先建 world 行，再走同一条保存逻辑 */
export async function createWorldFromDefinition(
  db: DB,
  input: { ownerId: string; definition: WorldDefinition },
): Promise<{ worldId: string; definition: WorldDefinition }> {
  const errors = validateWorldDefinition(input.definition)
  const layoutErrorList = layoutIssues(input.definition.locations)
  const all = [...errors, ...layoutErrorList.map((row) => row.reason)]
  if (all.length > 0) throw err.validation(all.join('；'))

  const ts = now()
  const worldId = ulid()
  await repo.insertWorld(db, {
    id: worldId,
    owner_id: input.ownerId,
    name: input.definition.name,
    template_id: 'custom',
    tz: input.definition.tz,
    currency: input.definition.currency,
    created_at: ts,
    updated_at: ts,
  })

  const saved = await saveDefinition(db, { ownerId: input.ownerId, worldId, definition: input.definition })
  if (!saved.ok || !saved.definition) {
    // 建到一半失败就把空壳收走，别留一个不能用的世界
    await run(db, 'DELETE FROM worlds WHERE id = ?', [worldId])
    throw err.validation(saved.errors.join('；') || '建城失败')
  }
  return { worldId, definition: saved.definition }
}

/** 删除世界：先解绑接入它的会话，再删世界让子表级联清理 */
export async function deleteWorld(
  db: DB,
  input: { ownerId: string; worldId: string },
): Promise<{ ok: boolean; unboundSessions: number }> {
  const world = await getWorld(db, input.ownerId, input.worldId)
  return withTx(db, async (tx) => {
    const unbound = await run(
      tx,
      'UPDATE ai_sessions SET world_id = NULL, actor_id = NULL WHERE world_id = ?',
      [world.id],
    )
    await repo.deleteWorld(tx, world.id)
    return { ok: true, unboundSessions: unbound.changes }
  })
}
