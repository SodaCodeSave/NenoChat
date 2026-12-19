import type { Executor } from '../index'
import { all, one, run } from '../index'

/** World 持久层的纯 SQL 层：只负责读写，校验与事务编排放在 world-service */

export interface WorldRow {
  id: string
  owner_id: string
  name: string
  template_id: string
  tz: string
  currency: string
  created_at: number
  updated_at: number
  clock_mode: 'real' | 'virtual'
  clock_rate: import('@nenochat/shared').WorldClockRate
  clock_anchor_real: number | null
  clock_anchor_virtual: number | null
  clock_anchor_elapsed: number | null
  clock_mode_changed_at: number | null
  clock_jump_version: number
}

export interface LocationRow {
  property_mode?: string | null
  property_amount?: number | null
  property_period?: string | null
  id: string
  world_id: string
  loc_key: string
  name: string
  kind: string
  description: string
  x: number
  y: number
  w: number
  h: number
}

export interface BusinessRow {
  id: string
  world_id: string
  location_id: string
  biz_key: string
  name: string
  kind: string
  description: string
  open_minute: number
  close_minute: number
  owner_actor_id: string | null
  /** 营收池：顾客付款进这里，工资与房租从这里扣 */
  balance: number
  rent: number
}

export interface ProductRow {
  id: string
  world_id: string
  business_id: string
  prod_key: string
  name: string
  kind: string
  price: number
  /** 进价；每卖出一件按「售价 − 进价」计毛利 */
  cost: number
  stock: number | null
  /** 每天补到这个量；null 表示不限量 */
  restock_to: number | null
  on_sale: number
}

export interface ActorRow {
  id: string
  world_id: string
  owner_id: string
  kind: string
  name: string
  user_id: string | null
  persona_id: string | null
  location_id: string | null
  activity: string
  activity_kind: string
  job_business_id: string | null
  job_title: string
  home_location_id?: string | null
  housing_tenure?: string | null
  housing_rent?: number | null
  housing_rent_period?: string | null
  housing_configured?: number
  created_at: number
  updated_at: number
}

export interface RoutineRow {
  id: string
  world_id: string
  actor_id: string
  location_id: string
  weekdays: string
  start_minute: number
  end_minute: number
  activity: string
  activity_kind: string
  priority: number
  active: number
  created_at: number
}

export interface NpcRow {
  actor_id: string
  world_id: string
  title: string
  speech_style: string
  bio: string
  business_id: string | null
}

export interface WalletRow {
  actor_id: string
  world_id: string
  balance: number
  total_income: number
  total_expense: number
  updated_at: number
}

export interface TransactionRow {
  id: string
  world_id: string
  actor_id: string
  kind: string
  amount: number
  balance_after: number
  business_id: string | null
  product_id: string | null
  quantity: number
  memo: string
  idempotency_key: string
  created_at: number
}

export interface InventoryRow {
  actor_id: string
  item_key: string
  name: string
  kind: string
  quantity: number
  updated_at: number
}

export interface EventRow {
  id: string
  world_id: string
  kind: string
  actor_id: string | null
  location_id: string | null
  business_id: string | null
  summary: string
  payload: string | null
  created_at: number
}

/* ------------------------------- worlds ------------------------------- */

export function listWorlds(db: Executor, ownerId: string): Promise<WorldRow[]> {
  return all<WorldRow>(db, 'SELECT * FROM worlds WHERE owner_id = ? ORDER BY created_at DESC', [ownerId])
}

export function findWorld(db: Executor, worldId: string): Promise<WorldRow | undefined> {
  return one<WorldRow>(db, 'SELECT * FROM worlds WHERE id = ?', [worldId])
}

export function insertWorld(db: Executor, row: Omit<WorldRow, 'clock_mode' | 'clock_rate' | 'clock_anchor_real' | 'clock_anchor_virtual' | 'clock_anchor_elapsed' | 'clock_mode_changed_at' | 'clock_jump_version'>): Promise<WorldRow | undefined> {
  return one<WorldRow>(
    db,
    `INSERT INTO worlds (id, owner_id, name, template_id, tz, currency, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    [row.id, row.owner_id, row.name, row.template_id, row.tz, row.currency, row.created_at, row.updated_at],
  )
}

export function touchWorld(db: Executor, worldId: string, ts: number): Promise<void> {
  return run(db, 'UPDATE worlds SET updated_at = ? WHERE id = ?', [ts, worldId]).then(() => undefined)
}

export function deleteWorld(db: Executor, worldId: string): Promise<void> {
  return run(db, 'DELETE FROM worlds WHERE id = ?', [worldId]).then(() => undefined)
}

/* ------------------------------ locations ------------------------------ */

export function listLocations(db: Executor, worldId: string): Promise<LocationRow[]> {
  return all<LocationRow>(db, 'SELECT * FROM world_locations WHERE world_id = ? ORDER BY x ASC, y ASC', [worldId])
}

export function findLocation(db: Executor, locationId: string): Promise<LocationRow | undefined> {
  return one<LocationRow>(db, 'SELECT * FROM world_locations WHERE id = ?', [locationId])
}

export function findLocationByKey(
  db: Executor,
  worldId: string,
  locKey: string,
): Promise<LocationRow | undefined> {
  return one<LocationRow>(db, 'SELECT * FROM world_locations WHERE world_id = ? AND loc_key = ?', [
    worldId,
    locKey,
  ])
}

export function insertLocation(db: Executor, row: LocationRow): Promise<void> {
  return run(
    db,
    `INSERT INTO world_locations (id, world_id, loc_key, name, kind, description, x, y, w, h)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(world_id, loc_key) DO NOTHING`,
    [row.id, row.world_id, row.loc_key, row.name, row.kind, row.description, row.x, row.y, row.w, row.h],
  ).then(() => undefined)
}

/* ----------------------------- businesses ----------------------------- */

export function listBusinesses(db: Executor, worldId: string): Promise<BusinessRow[]> {
  return all<BusinessRow>(db, 'SELECT * FROM world_businesses WHERE world_id = ? ORDER BY biz_key ASC', [worldId])
}

export function findBusiness(db: Executor, businessId: string): Promise<BusinessRow | undefined> {
  return one<BusinessRow>(db, 'SELECT * FROM world_businesses WHERE id = ?', [businessId])
}

export function findBusinessAtLocation(
  db: Executor,
  worldId: string,
  locationId: string,
): Promise<BusinessRow | undefined> {
  return one<BusinessRow>(db, 'SELECT * FROM world_businesses WHERE world_id = ? AND location_id = ? LIMIT 1', [
    worldId,
    locationId,
  ])
}

export function findBusinessByName(db: Executor, worldId: string, name: string): Promise<BusinessRow | undefined> {
  return one<BusinessRow>(
    db,
    'SELECT * FROM world_businesses WHERE world_id = ? AND name ILIKE ? ORDER BY biz_key ASC LIMIT 1',
    [worldId, `%${name}%`],
  )
}

export function insertBusiness(db: Executor, row: BusinessRow): Promise<void> {  return run(
    db,
    `INSERT INTO world_businesses
       (id, world_id, location_id, biz_key, name, kind, description, open_minute, close_minute,
        owner_actor_id, balance, rent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(world_id, biz_key) DO NOTHING`,
    [
      row.id,
      row.world_id,
      row.location_id,
      row.biz_key,
      row.name,
      row.kind,
      row.description,
      row.open_minute,
      row.close_minute,
      row.owner_actor_id,
      row.balance,
      row.rent,
    ],
  ).then(() => undefined)
}

/** 店铺营收池：顾客付款进这里，工资与房租从这里扣 */
export function lockBusiness(db: Executor, businessId: string): Promise<BusinessRow | undefined> {
  return one<BusinessRow>(db, 'SELECT * FROM world_businesses WHERE id = ? FOR UPDATE', [businessId])
}

export function updateBusinessBalance(db: Executor, businessId: string, balance: number): Promise<void> {
  return run(db, 'UPDATE world_businesses SET balance = ? WHERE id = ?', [balance, businessId]).then(() => undefined)
}

/** 商店经营者：只作为身份与归属，钱不进他的个人钱包 */
export function setBusinessOwner(db: Executor, businessId: string, actorId: string): Promise<void> {
  return run(db, 'UPDATE world_businesses SET owner_actor_id = ? WHERE id = ?', [actorId, businessId]).then(
    () => undefined,
  )
}

/* ------------------------------ products ------------------------------ */

export function listProducts(db: Executor, businessId: string): Promise<ProductRow[]> {
  return all<ProductRow>(db, 'SELECT * FROM world_products WHERE business_id = ? ORDER BY price ASC', [businessId])
}

export function listWorldProducts(db: Executor, worldId: string): Promise<ProductRow[]> {
  return all<ProductRow>(db, 'SELECT * FROM world_products WHERE world_id = ? ORDER BY business_id, price ASC', [
    worldId,
  ])
}

export function findProduct(db: Executor, productId: string): Promise<ProductRow | undefined> {
  return one<ProductRow>(db, 'SELECT * FROM world_products WHERE id = ?', [productId])
}

export function findProductByKey(
  db: Executor,
  businessId: string,
  prodKey: string,
): Promise<ProductRow | undefined> {
  return one<ProductRow>(db, 'SELECT * FROM world_products WHERE business_id = ? AND prod_key = ?', [
    businessId,
    prodKey,
  ])
}

export function findProductByName(
  db: Executor,
  businessId: string,
  name: string,
): Promise<ProductRow | undefined> {
  return one<ProductRow>(
    db,
    'SELECT * FROM world_products WHERE business_id = ? AND name ILIKE ? ORDER BY price ASC LIMIT 1',
    [businessId, `%${name}%`],
  )
}

export function insertProduct(db: Executor, row: ProductRow): Promise<void> {
  return run(
    db,
    `INSERT INTO world_products (id, world_id, business_id, prod_key, name, kind, price, cost, stock,
                                 restock_to, on_sale)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(business_id, prod_key) DO NOTHING`,
    [
      row.id,
      row.world_id,
      row.business_id,
      row.prod_key,
      row.name,
      row.kind,
      row.price,
      row.cost,
      row.stock,
      row.restock_to,
      row.on_sale,
    ],
  ).then(() => undefined)
}

/** 扣库存：返回受影响行数，0 表示库存不足（并发下单时以此为准） */
export async function takeStock(db: Executor, productId: string, quantity: number): Promise<number> {
  const result = await run(
    db,
    'UPDATE world_products SET stock = stock - ? WHERE id = ? AND stock IS NOT NULL AND stock >= ?',
    [quantity, productId, quantity],
  )
  return result.changes
}

/** 补货：把库存填到指定数量，不能超过上限 */
export function setProductStock(db: Executor, productId: string, stock: number): Promise<void> {
  return run(db, 'UPDATE world_products SET stock = ? WHERE id = ?', [stock, productId]).then(() => undefined)
}

/* ------------------------------- actors ------------------------------- */

export function listActors(db: Executor, worldId: string): Promise<ActorRow[]> {
  return all<ActorRow>(db, 'SELECT * FROM world_actors WHERE world_id = ? ORDER BY created_at ASC', [worldId])
}

/** 地图头像和人物同批读取，关联限制在世界所有者范围内。 */
export function listMapActors(db: Executor, worldId: string, ownerId: string): Promise<Array<ActorRow & { avatar_url: string | null }>> {
  return all(db, `SELECT a.*, CASE WHEN a.kind = 'user' THEN u.avatar_url
                  WHEN a.kind = 'ai' THEN p.avatar_url ELSE NULL END AS avatar_url
    FROM world_actors a
    JOIN worlds w ON w.id = a.world_id AND w.owner_id = ?
    LEFT JOIN users u ON a.kind = 'user' AND u.id = a.user_id AND u.id = w.owner_id
    LEFT JOIN ai_personas p ON a.kind = 'ai' AND p.id = a.persona_id AND p.owner_id = w.owner_id
    WHERE a.world_id = ? AND a.owner_id = w.owner_id ORDER BY a.created_at ASC`, [ownerId, worldId])
}

export function findActor(db: Executor, actorId: string): Promise<ActorRow | undefined> {
  return one<ActorRow>(db, 'SELECT * FROM world_actors WHERE id = ?', [actorId])
}

export function findActorByUser(
  db: Executor,
  worldId: string,
  userId: string,
): Promise<ActorRow | undefined> {
  return one<ActorRow>(db, 'SELECT * FROM world_actors WHERE world_id = ? AND user_id = ?', [worldId, userId])
}

export function findActorByPersona(
  db: Executor,
  worldId: string,
  personaId: string,
): Promise<ActorRow | undefined> {
  return one<ActorRow>(db, 'SELECT * FROM world_actors WHERE world_id = ? AND persona_id = ?', [
    worldId,
    personaId,
  ])
}

export function listActorsAtLocation(db: Executor, worldId: string, locationId: string): Promise<ActorRow[]> {
  return all<ActorRow>(
    db,
    'SELECT * FROM world_actors WHERE world_id = ? AND location_id = ? AND activity_kind <> ?',
    [worldId, locationId, 'gone'],
  )
}

export function insertActor(db: Executor, row: ActorRow): Promise<void> {
  return run(
    db,
    `INSERT INTO world_actors
       (id, world_id, owner_id, kind, name, user_id, persona_id, location_id, activity, activity_kind,
        job_business_id, job_title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
    [
      row.id,
      row.world_id,
      row.owner_id,
      row.kind,
      row.name,
      row.user_id,
      row.persona_id,
      row.location_id,
      row.activity,
      row.activity_kind,
      row.job_business_id,
      row.job_title,
      row.created_at,
      row.updated_at,
    ],
  ).then(() => undefined)
}

export function updateActorState(
  db: Executor,
  actorId: string,
  patch: { locationId?: string | null; activity?: string; activityKind?: string; ts: number },
): Promise<void> {
  return run(
    db,
    `UPDATE world_actors SET
       location_id = COALESCE(?, location_id),
       activity = COALESCE(?, activity),
       activity_kind = COALESCE(?, activity_kind),
       updated_at = ?
     WHERE id = ?`,
    [
      patch.locationId === undefined ? null : patch.locationId,
      patch.activity ?? null,
      patch.activityKind ?? null,
      patch.ts,
      actorId,
    ],
  ).then(() => undefined)
}

export function setActorHome(db: Executor, actorId: string, locationId: string, ts: number): Promise<void> {
  return run(db, 'UPDATE world_actors SET home_location_id = ?, updated_at = ? WHERE id = ?', [
    locationId,
    ts,
    actorId,
  ]).then(() => undefined)
}

export function updateActorJob(
  db: Executor,
  actorId: string,
  job: { businessId: string | null; title: string },
  ts: number,
): Promise<void> {
  return run(db, 'UPDATE world_actors SET job_business_id = ?, job_title = ?, updated_at = ? WHERE id = ?', [
    job.businessId,
    job.title,
    ts,
    actorId,
  ]).then(() => undefined)
}

/* ------------------------------ routines ------------------------------ */

export function listActorRoutines(db: Executor, actorId: string): Promise<RoutineRow[]> {
  return all<RoutineRow>(
    db,
    'SELECT * FROM world_routines WHERE actor_id = ? AND active = 1 ORDER BY start_minute ASC',
    [actorId],
  )
}

export function insertRoutine(
  db: Executor,
  row: {
    id: string
    world_id: string
    actor_id: string
    location_id: string
    weekdays: string
    start_minute: number
    end_minute: number
    activity: string
    activity_kind: string
    priority: number
    active: number
    created_at: number
  },
): Promise<void> {
  return run(
    db,
    `INSERT INTO world_routines
       (id, world_id, actor_id, location_id, weekdays, start_minute, end_minute,
        activity, activity_kind, priority, active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
    [
      row.id,
      row.world_id,
      row.actor_id,
      row.location_id,
      row.weekdays,
      row.start_minute,
      row.end_minute,
      row.activity,
      row.activity_kind,
      row.priority,
      row.active,
      row.created_at,
    ],
  ).then(() => undefined)
}

/* -------------------------------- npcs -------------------------------- */

export function findNpc(db: Executor, actorId: string): Promise<NpcRow | undefined> {
  return one<NpcRow>(db, 'SELECT * FROM world_npcs WHERE actor_id = ?', [actorId])
}

export function listNpcs(db: Executor, worldId: string): Promise<NpcRow[]> {
  return all<NpcRow>(db, 'SELECT * FROM world_npcs WHERE world_id = ?', [worldId])
}

export function insertNpc(db: Executor, row: NpcRow): Promise<void> {
  return run(
    db,
    `INSERT INTO world_npcs (actor_id, world_id, title, speech_style, bio, business_id)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(actor_id) DO NOTHING`,
    [row.actor_id, row.world_id, row.title, row.speech_style, row.bio, row.business_id],
  ).then(() => undefined)
}

/* ------------------------------- wallets ------------------------------- */

export function findWallet(db: Executor, actorId: string): Promise<WalletRow | undefined> {
  return one<WalletRow>(db, 'SELECT * FROM world_wallets WHERE actor_id = ?', [actorId])
}

export function insertWallet(db: Executor, row: WalletRow): Promise<void> {
  return run(
    db,
    `INSERT INTO world_wallets (actor_id, world_id, balance, total_income, total_expense, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(actor_id) DO NOTHING`,
    [row.actor_id, row.world_id, row.balance, row.total_income, row.total_expense, row.updated_at],
  ).then(() => undefined)
}

/** 行锁读钱包：并发扣款必须排队，否则两个人同时买会一起通过余额校验 */
export function lockWallet(db: Executor, actorId: string): Promise<WalletRow | undefined> {
  return one<WalletRow>(db, 'SELECT * FROM world_wallets WHERE actor_id = ? FOR UPDATE', [actorId])
}

export function updateWallet(
  db: Executor,
  actorId: string,
  input: { balance: number; income: number; expense: number; ts: number },
): Promise<void> {
  return run(
    db,
    `UPDATE world_wallets SET balance = ?, total_income = total_income + ?, total_expense = total_expense + ?,
       updated_at = ? WHERE actor_id = ?`,
    [input.balance, input.income, input.expense, input.ts, actorId],
  ).then(() => undefined)
}

/* ----------------------------- transactions ----------------------------- */

export function findTransactionByKey(db: Executor, key: string): Promise<TransactionRow | undefined> {
  return one<TransactionRow>(db, 'SELECT * FROM world_transactions WHERE idempotency_key = ?', [key])
}

export function insertTransaction(db: Executor, row: TransactionRow): Promise<void> {
  return run(
    db,
    `INSERT INTO world_transactions
       (id, world_id, actor_id, kind, amount, balance_after, business_id, product_id, quantity, memo,
        idempotency_key, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.world_id,
      row.actor_id,
      row.kind,
      row.amount,
      row.balance_after,
      row.business_id,
      row.product_id,
      row.quantity,
      row.memo,
      row.idempotency_key,
      row.created_at,
    ],
  ).then(() => undefined)
}

export function listTransactions(db: Executor, actorId: string, limit: number): Promise<TransactionRow[]> {
  return all<TransactionRow>(
    db,
    'SELECT * FROM world_transactions WHERE actor_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
    [actorId, limit],
  )
}

/** 当天收入合计：正数流水之和，支出不计入 */
export async function sumIncomeSince(db: Executor, actorId: string, sinceTs: number): Promise<number> {
  const row = await one<{ total: number | null }>(
    db,
    'SELECT SUM(amount) AS total FROM world_transactions WHERE actor_id = ? AND created_at >= ? AND amount > 0',
    [actorId, sinceTs],
  )
  return row?.total ?? 0
}

/* ------------------------------ inventory ------------------------------ */

export function listInventory(db: Executor, actorId: string): Promise<InventoryRow[]> {
  return all<InventoryRow>(
    db,
    'SELECT * FROM world_inventory WHERE actor_id = ? AND quantity > 0 ORDER BY updated_at DESC',
    [actorId],
  )
}

export function addInventoryItem(
  db: Executor,
  input: { actorId: string; itemKey: string; name: string; kind: string; quantity: number; ts: number },
): Promise<void> {
  return run(
    db,
    `INSERT INTO world_inventory (actor_id, item_key, name, kind, quantity, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(actor_id, item_key) DO UPDATE SET
       quantity = world_inventory.quantity + excluded.quantity,
       name = excluded.name,
       kind = excluded.kind,
       updated_at = excluded.updated_at`,
    [input.actorId, input.itemKey, input.name, input.kind, input.quantity, input.ts],
  ).then(() => undefined)
}

/* ------------------------------- events ------------------------------- */

export function insertEvent(db: Executor, row: EventRow): Promise<void> {
  return run(
    db,
    `INSERT INTO world_events (id, world_id, kind, actor_id, location_id, business_id, summary, payload, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.world_id,
      row.kind,
      row.actor_id,
      row.location_id,
      row.business_id,
      row.summary,
      row.payload,
      row.created_at,
    ],
  ).then(() => undefined)
}

export async function addWitnesses(
  db: Executor,
  eventId: string,
  actorIds: string[],
  channel = 'present',
  viaActorId: string | null = null,
): Promise<void> {
  for (const actorId of new Set(actorIds)) {
    if (!actorId) continue
    await run(
      db,
      `INSERT INTO world_event_witnesses (event_id, actor_id, channel, via_actor_id)
       VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      [eventId, actorId, channel, viaActorId],
    )
  }
}

/** 某条事件都有谁感知到、以什么方式（亲历 / 听见 / 听人转述） */
export function listEventWitnesses(
  db: Executor,
  eventId: string,
): Promise<Array<{ actor_id: string; channel: string; via_actor_id: string | null }>> {
  return all(db, 'SELECT actor_id, channel, via_actor_id FROM world_event_witnesses WHERE event_id = ?', [
    eventId,
  ])
}

/** 某个地点最近的对话事件：谁站在这里都能知道，不需要先有 witness 记录 */
export function listLocationTalkEvents(
  db: Executor,
  worldId: string,
  locationId: string,
  sinceTs: number,
  limit: number,
): Promise<EventRow[]> {
  return all<EventRow>(
    db,
    `SELECT * FROM world_events
      WHERE world_id = ? AND location_id = ? AND kind = 'talk' AND created_at >= ?
      ORDER BY created_at DESC, id DESC LIMIT ?`,
    [worldId, locationId, sinceTs, limit],
  )
}

/** 某个 Actor 感知到的最近事件，按时间倒序 */
export function listWitnessedEvents(db: Executor, actorId: string, limit: number): Promise<EventRow[]> {
  return all<EventRow>(
    db,
    `SELECT e.* FROM world_events e
       JOIN world_event_witnesses w ON w.event_id = e.id
     WHERE w.actor_id = ?
     ORDER BY e.created_at DESC, e.id DESC LIMIT ?`,
    [actorId, limit],
  )
}

export function listWorldEvents(db: Executor, worldId: string, limit: number): Promise<EventRow[]> {
  return all<EventRow>(
    db,
    'SELECT * FROM world_events WHERE world_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
    [worldId, limit],
  )
}

/** 清掉过期事件；见证记录由外键级联一起删，不会留下孤立行 */
export function purgeEventsBefore(db: Executor, worldId: string, before: number): Promise<number> {
  return run(db, 'DELETE FROM world_events WHERE world_id = ? AND created_at < ?', [worldId, before]).then(
    (result) => result.changes,
  )
}

/* ------------------------------- jobs ------------------------------- */

export interface JobRow {
  id: string
  world_id: string
  business_id: string
  job_key: string
  title: string
  description: string
  hourly_wage: number
  weekdays: string
  start_minute: number
  end_minute: number
  openings: number
  active: number
  created_at: number
}

export interface ShiftRow {
  id: string
  world_id: string
  actor_id: string
  business_id: string
  job_id: string | null
  job_title: string
  weekdays: string
  start_minute: number
  end_minute: number
  hourly_wage: number
  active: number
  created_at: number
}

export interface ShiftSessionRow {
  id: string
  world_id: string
  shift_id: string
  actor_id: string
  business_id: string
  day_key: string
  started_at: number
  ended_at: number | null
  minutes: number | null
  wage: number | null
  status: string
  /** 已累计的在岗分钟：离开再回来接着算 */
  accrued_minutes: number
  created_at: number
  updated_at: number
}

export function insertJob(db: Executor, row: JobRow): Promise<void> {
  return run(
    db,
    `INSERT INTO world_jobs
       (id, world_id, business_id, job_key, title, description, hourly_wage, weekdays,
        start_minute, end_minute, openings, active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(world_id, business_id, job_key) DO NOTHING`,
    [
      row.id,
      row.world_id,
      row.business_id,
      row.job_key,
      row.title,
      row.description,
      row.hourly_wage,
      row.weekdays,
      row.start_minute,
      row.end_minute,
      row.openings,
      row.active,
      row.created_at,
    ],
  ).then(() => undefined)
}

export function listJobs(db: Executor, worldId: string): Promise<JobRow[]> {
  return all<JobRow>(db, 'SELECT * FROM world_jobs WHERE world_id = ? AND active = 1 ORDER BY hourly_wage DESC', [
    worldId,
  ])
}

export function findJob(db: Executor, jobId: string): Promise<JobRow | undefined> {
  return one<JobRow>(db, 'SELECT * FROM world_jobs WHERE id = ?', [jobId])
}

/** 某个岗位已经排了几个人 */
export async function countHired(db: Executor, businessId: string, title: string): Promise<number> {
  const row = await one<{ total: number }>(
    db,
    'SELECT COUNT(*)::int AS total FROM world_shifts WHERE business_id = ? AND job_title = ? AND active = 1',
    [businessId, title],
  )
  return row?.total ?? 0
}

export function insertShift(db: Executor, row: ShiftRow): Promise<void> {
  return run(
    db,
    `INSERT INTO world_shifts
       (id, world_id, actor_id, business_id, job_id, job_title, weekdays,
        start_minute, end_minute, hourly_wage, active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
    [
      row.id,
      row.world_id,
      row.actor_id,
      row.business_id,
      row.job_id,
      row.job_title,
      row.weekdays,
      row.start_minute,
      row.end_minute,
      row.hourly_wage,
      row.active,
      row.created_at,
    ],
  ).then(() => undefined)
}

export function listShiftsOfActor(db: Executor, actorId: string): Promise<ShiftRow[]> {
  return all<ShiftRow>(db, 'SELECT * FROM world_shifts WHERE actor_id = ? AND active = 1 ORDER BY start_minute', [
    actorId,
  ])
}

export function listActiveShifts(db: Executor, worldId: string): Promise<ShiftRow[]> {
  return all<ShiftRow>(db, 'SELECT * FROM world_shifts WHERE world_id = ? AND active = 1', [worldId])
}

export function findShiftById(db: Executor, shiftId: string): Promise<ShiftRow | undefined> {
  return one<ShiftRow>(db, 'SELECT * FROM world_shifts WHERE id = ?', [shiftId])
}

export function deactivateShift(db: Executor, shiftId: string): Promise<void> {
  return run(db, 'UPDATE world_shifts SET active = 0 WHERE id = ?', [shiftId]).then(() => undefined)
}

export function findSessionByShiftDay(
  db: Executor,
  shiftId: string,
  dayKey: string,
): Promise<ShiftSessionRow | undefined> {
  return one<ShiftSessionRow>(
    db,
    'SELECT * FROM world_shift_sessions WHERE shift_id = ? AND day_key = ?',
    [shiftId, dayKey],
  )
}

export function insertSession(db: Executor, row: ShiftSessionRow): Promise<void> {
  return run(
    db,
    `INSERT INTO world_shift_sessions
       (id, world_id, shift_id, actor_id, business_id, day_key, started_at, ended_at, minutes, wage,
        status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(shift_id, day_key) DO NOTHING`,
    [
      row.id,
      row.world_id,
      row.shift_id,
      row.actor_id,
      row.business_id,
      row.day_key,
      row.started_at,
      row.ended_at,
      row.minutes,
      row.wage,
      row.status,
      row.created_at,
      row.updated_at,
    ],
  ).then(() => undefined)
}

export function closeSession(
  db: Executor,
  input: { id: string; endedAt: number; minutes: number; wage: number; ts: number },
): Promise<void> {
  return run(
    db,
    `UPDATE world_shift_sessions
       SET ended_at = ?, minutes = ?, wage = ?, status = 'closed', updated_at = ?
     WHERE id = ? AND status = 'open'`,
    [input.endedAt, input.minutes, input.wage, input.ts, input.id],
  ).then(() => undefined)
}

export function listOpenSessions(db: Executor, worldId: string): Promise<ShiftSessionRow[]> {
  return all<ShiftSessionRow>(db, "SELECT * FROM world_shift_sessions WHERE world_id = ? AND status = 'open'", [
    worldId,
  ])
}

/** 还没结账的会话：包含「暂时离开」的那种，窗口走完同样要封账 */
export function listUnsettledSessions(db: Executor, worldId: string): Promise<ShiftSessionRow[]> {
  return all<ShiftSessionRow>(
    db,
    "SELECT * FROM world_shift_sessions WHERE world_id = ? AND status <> 'closed'",
    [worldId],
  )
}

/** 暂时离开：本段时长并入累计，账先不结 */
export function pauseSession(
  db: Executor,
  input: { id: string; endedAt: number; accruedMinutes: number; ts: number },
): Promise<void> {
  return run(
    db,
    `UPDATE world_shift_sessions
       SET ended_at = ?, accrued_minutes = ?, status = 'paused', updated_at = ?
     WHERE id = ? AND status = 'open'`,
    [input.endedAt, input.accruedMinutes, input.ts, input.id],
  ).then(() => undefined)
}

/** 回到岗位：重新开始计这一段，累计值保留 */
export function reopenSession(
  db: Executor,
  input: { id: string; startedAt: number; ts: number },
): Promise<void> {
  return run(
    db,
    `UPDATE world_shift_sessions
       SET started_at = ?, ended_at = NULL, status = 'open', updated_at = ?
     WHERE id = ? AND status = 'paused'`,
    [input.startedAt, input.ts, input.id],
  ).then(() => undefined)
}

export function listSessionsOfActor(db: Executor, actorId: string, limit: number): Promise<ShiftSessionRow[]> {
  return all<ShiftSessionRow>(
    db,
    'SELECT * FROM world_shift_sessions WHERE actor_id = ? ORDER BY started_at DESC LIMIT ?',
    [actorId, limit],
  )
}

/* ---------------------- 编辑：更新与删除 ---------------------- */

export interface WorldMetaPatch {
  name: string
  currency: string
  tz: string
}

export function updateWorldMeta(db: Executor, worldId: string, patch: WorldMetaPatch, ts: number): Promise<void> {
  return run(db, 'UPDATE worlds SET name = ?, currency = ?, tz = ?, updated_at = ? WHERE id = ?', [
    patch.name,
    patch.currency,
    patch.tz,
    ts,
    worldId,
  ]).then(() => undefined)
}

export interface LocationPatch {
  name: string
  kind: string
  description: string
  x: number
  y: number
  w: number
  h: number
}

export function updateLocation(db: Executor, locationId: string, patch: LocationPatch): Promise<void> {
  return run(
    db,
    'UPDATE world_locations SET name = ?, kind = ?, description = ?, x = ?, y = ?, w = ?, h = ? WHERE id = ?',
    [patch.name, patch.kind, patch.description, patch.x, patch.y, patch.w, patch.h, locationId],
  ).then(() => undefined)
}

export function deleteLocation(db: Executor, locationId: string): Promise<void> {
  return run(db, 'DELETE FROM world_locations WHERE id = ?', [locationId]).then(() => undefined)
}

export interface BusinessPatch {
  location_id: string
  name: string
  kind: string
  description: string
  open_minute: number
  close_minute: number
}

export function updateBusiness(db: Executor, businessId: string, patch: BusinessPatch): Promise<void> {
  return run(
    db,
    `UPDATE world_businesses
       SET location_id = ?, name = ?, kind = ?, description = ?, open_minute = ?, close_minute = ?
     WHERE id = ?`,
    [
      patch.location_id,
      patch.name,
      patch.kind,
      patch.description,
      patch.open_minute,
      patch.close_minute,
      businessId,
    ],
  ).then(() => undefined)
}

export function deleteBusiness(db: Executor, businessId: string): Promise<void> {
  return run(db, 'DELETE FROM world_businesses WHERE id = ?', [businessId]).then(() => undefined)
}

export interface ProductPatch {
  name: string
  kind: string
  price: number
  /** 进价；每卖出一件按「售价 − 进价」计毛利 */
  cost: number
  stock: number | null
  /** 每天补到这个量；null 表示不限量 */
  restock_to: number | null
  on_sale: number
}

export function updateProduct(db: Executor, productId: string, patch: ProductPatch): Promise<void> {
  return run(
    db,
    'UPDATE world_products SET name = ?, kind = ?, price = ?, cost = ?, stock = ?, restock_to = ?, on_sale = ? WHERE id = ?',
    [patch.name, patch.kind, patch.price, patch.cost, patch.stock, patch.restock_to, patch.on_sale, productId],
  ).then(() => undefined)
}

export function deleteProduct(db: Executor, productId: string): Promise<void> {
  return run(db, 'DELETE FROM world_products WHERE id = ?', [productId]).then(() => undefined)
}

export interface NpcPatch {
  title: string
  speech_style: string
  bio: string
  business_id: string | null
}

export function updateNpc(db: Executor, actorId: string, patch: NpcPatch): Promise<void> {
  return run(
    db,
    'UPDATE world_npcs SET title = ?, speech_style = ?, bio = ?, business_id = ? WHERE actor_id = ?',
    [patch.title, patch.speech_style, patch.bio, patch.business_id, actorId],
  ).then(() => undefined)
}

export function updateActorName(db: Executor, actorId: string, name: string, ts: number): Promise<void> {
  return run(db, 'UPDATE world_actors SET name = ?, updated_at = ? WHERE id = ?', [name, ts, actorId]).then(
    () => undefined,
  )
}

/** 删人物：班次、钱包、库存、会话都随外键级联；有流水的人不许删，见 service 的保护规则 */
export function deleteActor(db: Executor, actorId: string): Promise<void> {
  return run(db, 'DELETE FROM world_actors WHERE id = ?', [actorId]).then(() => undefined)
}

export interface JobPatch {
  title: string
  description: string
  hourly_wage: number
  weekdays: string
  start_minute: number
  end_minute: number
  openings: number
}

export function updateJob(db: Executor, jobId: string, patch: JobPatch): Promise<void> {
  return run(
    db,
    `UPDATE world_jobs
       SET title = ?, description = ?, hourly_wage = ?, weekdays = ?,
           start_minute = ?, end_minute = ?, openings = ?
     WHERE id = ?`,
    [
      patch.title,
      patch.description,
      patch.hourly_wage,
      patch.weekdays,
      patch.start_minute,
      patch.end_minute,
      patch.openings,
      jobId,
    ],
  ).then(() => undefined)
}

export function deleteJob(db: Executor, jobId: string): Promise<void> {
  return run(db, 'DELETE FROM world_jobs WHERE id = ?', [jobId]).then(() => undefined)
}

/** 某人有没有任何流水（删人前的保护判断） */
export async function countTransactionsOfActor(db: Executor, actorId: string): Promise<number> {
  const row = await one<{ total: number }>(
    db,
    'SELECT COUNT(*)::int AS total FROM world_transactions WHERE actor_id = ?',
    [actorId],
  )
  return row?.total ?? 0
}

/** 某家店有没有未封账的班次；「暂时离开」也算挂着，账没结就不能删店 */
export async function countOpenSessionsOfBusiness(db: Executor, businessId: string): Promise<number> {
  const row = await one<{ total: number }>(
    db,
    "SELECT COUNT(*)::int AS total FROM world_shift_sessions WHERE business_id = ? AND status <> 'closed'",
    [businessId],
  )
  return row?.total ?? 0
}

/** 某地点上挂着几家店 */
export async function countBusinessesAtLocation(db: Executor, locationId: string): Promise<number> {
  const row = await one<{ total: number }>(
    db,
    'SELECT COUNT(*)::int AS total FROM world_businesses WHERE location_id = ?',
    [locationId],
  )
  return row?.total ?? 0
}

/** 某地点上站着几个人（不含已离开的） */
export async function countActorsAtLocation(db: Executor, locationId: string): Promise<number> {
  const row = await one<{ total: number }>(
    db,
    "SELECT COUNT(*)::int AS total FROM world_actors WHERE location_id = ? AND activity_kind <> 'gone'",
    [locationId],
  )
  return row?.total ?? 0
}

/** 某人身上有没有未封账的班次 */
export async function countOpenSessionsOfActor(db: Executor, actorId: string): Promise<number> {
  const row = await one<{ total: number }>(
    db,
    "SELECT COUNT(*)::int AS total FROM world_shift_sessions WHERE actor_id = ? AND status = 'open'",
    [actorId],
  )
  return row?.total ?? 0
}

/** 岗位下已经排了几个人（删岗位前的保护判断） */
export async function countShiftsOfJob(db: Executor, businessId: string, title: string): Promise<number> {
  const row = await one<{ total: number }>(
    db,
    'SELECT COUNT(*)::int AS total FROM world_shifts WHERE business_id = ? AND job_title = ? AND active = 1',
    [businessId, title],
  )
  return row?.total ?? 0
}

/* ------------------------------- needs ------------------------------- */

export interface NeedRow {
  actor_id: string
  need_key: string
  value: number
  settled_at: number
}

export function listNeeds(db: Executor, actorId: string): Promise<NeedRow[]> {
  return all<NeedRow>(db, 'SELECT * FROM world_needs WHERE actor_id = ?', [actorId])
}

/** 一次取多个人的需求，地图与上下文里按批读，避免 N+1 */
export function listNeedsOfActors(db: Executor, actorIds: string[]): Promise<NeedRow[]> {
  if (actorIds.length === 0) return Promise.resolve([])
  return all<NeedRow>(db, 'SELECT * FROM world_needs WHERE actor_id = ANY(?::text[])', [actorIds])
}

export function upsertNeed(
  db: Executor,
  input: { actorId: string; needKey: string; value: number; settledAt: number },
): Promise<void> {
  return run(
    db,
    `INSERT INTO world_needs (actor_id, need_key, value, settled_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(actor_id, need_key) DO UPDATE SET
       value = excluded.value,
       settled_at = excluded.settled_at`,
    [input.actorId, input.needKey, input.value, input.settledAt],
  ).then(() => undefined)
}

/* --------------------------- business ledger --------------------------- */

export interface BusinessLedgerRow {
  id: string
  world_id: string
  business_id: string
  kind: string
  amount: number
  balance_after: number
  memo: string
  idempotency_key: string
  created_at: number
}

export function findBusinessLedgerByKey(
  db: Executor,
  key: string,
): Promise<BusinessLedgerRow | undefined> {
  return one<BusinessLedgerRow>(db, 'SELECT * FROM world_business_ledger WHERE idempotency_key = ?', [key])
}

export function insertBusinessLedger(db: Executor, row: BusinessLedgerRow): Promise<void> {
  return run(
    db,
    `INSERT INTO world_business_ledger
       (id, world_id, business_id, kind, amount, balance_after, memo, idempotency_key, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.world_id,
      row.business_id,
      row.kind,
      row.amount,
      row.balance_after,
      row.memo,
      row.idempotency_key,
      row.created_at,
    ],
  ).then(() => undefined)
}

export function listBusinessLedger(db: Executor, businessId: string, limit: number): Promise<BusinessLedgerRow[]> {
  return all<BusinessLedgerRow>(
    db,
    'SELECT * FROM world_business_ledger WHERE business_id = ? ORDER BY created_at DESC LIMIT ?',
    [businessId, limit],
  )
}

export async function updateActorHousing(db: Executor, actorId: string, worldId: string, input: { homeLocationId: string | null; tenure: string | null; rent: number | null; rentPeriod: string | null }): Promise<void> {
  await run(db, 'UPDATE world_actors SET home_location_id = ?, housing_tenure = ?, housing_rent = ?, housing_rent_period = ?, housing_configured = 1, updated_at = ? WHERE id = ? AND world_id = ?', [input.homeLocationId, input.tenure, input.rent, input.rentPeriod, Date.now(), actorId, worldId])
}
