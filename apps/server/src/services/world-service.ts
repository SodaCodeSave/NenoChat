import {
  DEFAULT_WORLD_TEMPLATE_ID,
  findWorldTemplate,
  isOpenAt,
  renderOpenHours,
  renderWorldContext,
  ulid,
  worldClock,
  type WorldBusinessView,
  type WorldContextInput,
  type WorldInventoryItemView,
  type WorldMapView,
  type WorldPresentActor,
  type WorldProductView,
  type WorldTransactionView,
  type WorldWalletView,
} from '@nenochat/shared'
import type { DB } from '../db'
import { run } from '../db'
import { withTx } from '../db/tx'
import * as repo from '../db/repo/world'
import * as memoryRepo from '../db/repo/memory'
import { err } from '../util/errors'
import { now } from '../util/clock'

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
          stock: product.stock,
          on_sale: 1,
        })
      }

      // 店员 NPC：人设与运行态分开落表，位置就在自己的店里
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
      location_id: input.homeLocationId ?? null,
      activity: '刚搬来小镇',
      activity_kind: 'idle',
      job_business_id: null,
      job_title: '',
      created_at: ts,
      updated_at: ts,
    })
    await repo.insertWallet(tx, {
      actor_id: actorId,
      world_id: input.worldId,
      balance: 0,
      total_income: 0,
      total_expense: 0,
      updated_at: ts,
    })
    await repo.touchWorld(tx, input.worldId, ts)
  })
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

export function clockOf(world: repo.WorldRow, ts: number = now()) {
  return worldClock(world.tz, ts)
}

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
  const world = await getWorld(db, input.ownerId, input.worldId)
  const clock = worldClock(world.tz)

  const [locations, businesses, products, actors, npcs, selfActor, events] = await Promise.all([
    repo.listLocations(db, world.id),
    repo.listBusinesses(db, world.id),
    repo.listWorldProducts(db, world.id),
    repo.listActors(db, world.id),
    repo.listNpcs(db, world.id),
    repo.findActorByUser(db, world.id, input.ownerId),
    repo.listWorldEvents(db, world.id, 8),
  ])

  const locationName = new Map(locations.map((row) => [row.id, row.name]))
  const npcOf = new Map(npcs.map((row) => [row.actor_id, row]))
  const businessName = new Map(businesses.map((row) => [row.id, row.name]))
  const selfActorId = input.viewerActorId ?? selfActor?.id ?? null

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
    products: products.filter((product) => product.business_id === row.id).map(productView),
  }))

  const wallet = selfActorId ? await walletView(db, selfActorId, clock.minutes) : null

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
    actors: actors.map((row) => ({
      id: row.id,
      worldId: row.world_id,
      kind: row.kind as 'user' | 'ai' | 'npc',
      name: row.name,
      role: npcOf.get(row.id)?.title || (row.kind === 'ai' ? 'AI 角色' : '居民'),
      locationId: row.location_id,
      locationName: row.location_id ? (locationName.get(row.location_id) ?? null) : null,
      activity: row.activity,
      activityKind: row.activity_kind,
      jobTitle: row.job_title,
      jobBusinessName: row.job_business_id ? (businessName.get(row.job_business_id) ?? null) : null,
      isSelf: row.id === selfActorId,
    })),
    selfActorId,
    wallet,
    recentEvents: events.map((row) => ({
      id: row.id,
      kind: row.kind,
      summary: row.summary,
      actorName: actors.find((actor) => actor.id === row.actor_id)?.name ?? null,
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
  return eventId
}

/** 同一地点的所有 Actor 都感知得到；远处的人没有 witness 记录，也就不知道 */
async function witnessesAt(db: DB, worldId: string, locationId: string | null): Promise<string[]> {
  if (!locationId) return []
  const actors = await repo.listActorsAtLocation(db, worldId, locationId)
  return actors.map((actor) => actor.id)
}

/* ------------------------------ 移动 ------------------------------ */

export async function moveActor(
  db: DB,
  input: { worldId: string; ownerId: string; actorId: string; locationId: string; activity?: string },
): Promise<{ locationName: string }> {
  const world = await getWorld(db, input.ownerId, input.worldId)
  const location = await repo.findLocation(db, input.locationId)
  if (!location || location.world_id !== world.id) throw err.notFound('地点不存在')

  const actor = await repo.findActor(db, input.actorId)
  if (!actor || actor.world_id !== world.id) throw err.notFound('人物不存在')

  const ts = now()
  await withTx(db, async (tx) => {
    await repo.updateActorState(tx, actor.id, {
      locationId: location.id,
      activity: input.activity?.trim() || `在${location.name}`,
      activityKind: 'idle',
      ts,
    })
    await recordEvent(tx, {
      worldId: world.id,
      kind: 'move',
      actorId: actor.id,
      locationId: location.id,
      summary: `${actor.name}去了${location.name}`,
      witnessActorIds: [actor.id, ...(await witnessesAt(tx, world.id, location.id))],
      ts,
    })
    await repo.touchWorld(tx, world.id, ts)
  })
  return { locationName: location.name }
}

/* ------------------------------ 购买 ------------------------------ */

export type PurchaseFailure =
  | 'not_found'
  | 'closed'
  | 'not_on_sale'
  | 'sold_out'
  | 'insufficient_funds'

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
  },
): Promise<PurchaseResult> {
  const world = await repo.findWorld(db, input.worldId)
  if (!world) return { ok: false, reason: 'not_found', detail: '世界不存在' }

  const buyer = await repo.findActor(db, input.buyerActorId)
  if (!buyer || buyer.world_id !== world.id) {
    return { ok: false, reason: 'not_found', detail: '买家不存在' }
  }

  const quantity = Math.max(1, Math.min(20, Math.floor(input.quantity ?? 1)))

  return withTx(db, async (tx) => {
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
        price: product?.price,
        quantity: previous.quantity,
        total: Math.abs(previous.amount),
        productName: product?.name,
        businessName: business?.name,
      } satisfies PurchaseResult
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
    const clock = worldClock(world.tz)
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

    // 商店收益：店主 Actor 有钱包才进账，没有就只记流水
    if (business.owner_actor_id) {
      const ownerWallet = await repo.lockWallet(tx, business.owner_actor_id)
      if (ownerWallet) {
        await repo.updateWallet(tx, business.owner_actor_id, {
          balance: ownerWallet.balance + total,
          income: total,
          expense: 0,
          ts,
        })
      }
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

    const witnessIds = await witnessesAt(tx, world.id, business.location_id)
    for (const witnessId of witnessIds) {
      if (witnessId === buyer.id) continue
      await rememberForActor(tx, {
        ownerId: world.owner_id,
        actorId: witnessId,
        content: `${buyer.name}在${business.name}买了${product.name}×${quantity}，花了 ${total} ${world.currency}`,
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

/* ------------------------------ 查询视图 ------------------------------ */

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
  input: { ownerId: string; worldId: string; actorId: string; budgetTokens: number },
): Promise<WorldContextBundle> {
  const world = await getWorld(db, input.ownerId, input.worldId)
  const clock = worldClock(world.tz)

  const actor = await repo.findActor(db, input.actorId)
  if (!actor) throw err.notFound('人物不存在')

  const location = actor.location_id ? await repo.findLocation(db, actor.location_id) : undefined
  const [wallet, inventory, presentActors, npcs, business, events, userActor] = await Promise.all([
    repo.findWallet(db, actor.id),
    repo.listInventory(db, actor.id),
    location ? repo.listActorsAtLocation(db, world.id, location.id) : Promise.resolve([]),
    repo.listNpcs(db, world.id),
    location ? repo.findBusinessAtLocation(db, world.id, location.id) : Promise.resolve(undefined),
    repo.listWitnessedEvents(db, actor.id, 5),
    repo.findActorByUser(db, world.id, input.ownerId),
  ])
  const memories = actor.kind === 'user' ? [] : await actorMemories(db, input.ownerId, actor.id, 3)

  const sinceDayStart = now() - clock.minutes * 60_000
  const todayIncome = await repo.sumIncomeSince(db, actor.id, sinceDayStart)

  const npcOf = new Map(npcs.map((row) => [row.actor_id, row]))
  const businessName = business ? business.name : null
  const onShift = !!business && actor.job_business_id === business.id && actor.activity_kind === 'working'

  const present: WorldPresentActor[] = presentActors
    .filter((row) => row.id !== actor.id)
    .slice(0, 6)
    .map((row) => ({
      name: row.name,
      role: npcOf.get(row.id)?.title || (row.kind === 'ai' ? 'AI 角色' : row.kind === 'user' ? '镇上的住客' : '居民'),
      doing: row.activity || undefined,
    }))

  const selfState: WorldContextInput['self'] = {
    actorName: actor.name,
    locationName: location?.name ?? '',
    locationDesc: location?.description || undefined,
    activity: actor.activity,
    jobTitle: actor.job_title || undefined,
    jobBusinessName: businessName ?? undefined,
    onShift,
    balance: wallet?.balance ?? 0,
    todayIncome,
    inventorySummary:
      inventory.length > 0
        ? inventory
            .slice(0, 5)
            .map((row) => `${row.name}×${row.quantity}`)
            .join('、')
        : undefined,
  }

  const { text } = renderWorldContext({
    clock,
    budgetTokens: input.budgetTokens,
    self: selfState,
    around:
      location || present.length > 0 || events.length > 0
        ? {
            presentActors: present,
            place: business
              ? {
                  name: business.name,
                  open: isOpenAt(business.open_minute, business.close_minute, clock.minutes),
                  hours: renderOpenHours(business.open_minute, business.close_minute),
                }
              : undefined,
            recentEvents: events.map((event) => event.summary),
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
