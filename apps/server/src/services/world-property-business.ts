import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { WORLD_BUSINESS_KINDS, WORLD_PRODUCT_KINDS } from '@nenochat/shared'
import { all, one, run, type DB } from '../db'
import { withTx } from '../db/tx'
import { err } from '../util/errors'

const proposalSchema = z.object({
  name: z.string().trim().min(1).max(40),
  kind: z.enum(WORLD_BUSINESS_KINDS).default('shop'),
  openMinute: z.number().int().min(0).max(1439),
  closeMinute: z.number().int().min(0).max(1439),
  products: z.array(z.object({ name: z.string().trim().min(1).max(40), kind: z.enum(WORLD_PRODUCT_KINDS).default('goods'), price: z.number().int().min(0).max(1000000) })).min(1).max(10),
}).strict()
type Claim = { id: string; location_id: string; actor_id: string; mode: string; amount: number; period: string | null; proposal: string | null; business_id: string | null }
async function owned(db: DB, worldId: string, ownerId: string) {
  if (!await one(db, 'SELECT id FROM worlds WHERE id = ? AND owner_id = ?', [worldId, ownerId])) throw err.notFound('世界不存在')
}
export async function listProperties(db: DB, worldId: string, ownerId: string) {
  await owned(db, worldId, ownerId)
  const properties = await all(db, `SELECT l.id, l.name, l.property_mode AS mode, l.property_amount AS amount, l.property_period AS period
    FROM world_locations l WHERE l.world_id = ? AND l.property_mode IN ('rent', 'buyout') AND l.property_amount IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM world_property_claims c WHERE c.location_id = l.id)
    AND NOT EXISTS (SELECT 1 FROM world_actors a WHERE a.home_location_id = l.id)
    AND NOT EXISTS (SELECT 1 FROM world_businesses b WHERE b.location_id = l.id) ORDER BY l.name`, [worldId])
  const claims = await all<Claim & { name: string }>(db, `SELECT c.*, l.name FROM world_property_claims c JOIN world_locations l ON l.id = c.location_id WHERE c.world_id = ? AND c.owner_id = ? ORDER BY c.created_at`, [worldId, ownerId])
  return { properties, claims: claims.map(c => ({ id: c.id, name: c.name, locationId: c.location_id, actorId: c.actor_id, mode: c.mode, amount: c.amount, period: c.period, proposal: c.proposal ? JSON.parse(c.proposal) : null, businessId: c.business_id })) }
}
export async function claimProperty(db: DB, worldId: string, ownerId: string, locationId: string, actorId: string, expected: { mode: string; amount: number; period: string | null }) {
  return withTx(db, async tx => {
    await owned(tx, worldId, ownerId)
    const loc = await one<{ name: string; property_mode: string | null; property_amount: number | null; property_period: string | null }>(tx, 'SELECT name, property_mode, property_amount, property_period FROM world_locations WHERE id = ? AND world_id = ? FOR UPDATE', [locationId, worldId])
    if (!loc) throw err.notFound('地点不存在')
    const existing = await one<Claim>(tx, 'SELECT * FROM world_property_claims WHERE location_id = ?', [locationId])
    if (existing) {
      if (existing.actor_id !== actorId) throw err.conflict('该地点已认领')
      return { id: existing.id, replayed: true }
    }
    if (!['rent', 'buyout'].includes(loc.property_mode ?? '') || loc.property_amount === null || loc.property_amount < 0 || (loc.property_mode === 'rent' && !['daily', 'weekly', 'monthly'].includes(loc.property_period ?? ''))) throw err.conflict('地点未挂牌')
    if (loc.property_mode !== expected.mode || loc.property_amount !== expected.amount || loc.property_period !== expected.period) throw err.conflict('挂牌条件已变化，请刷新后确认')
    if (await one(tx, 'SELECT id FROM world_actors WHERE home_location_id = ?', [locationId])) throw err.conflict('地点仍是角色住址，不能认领')
    if (await one(tx, 'SELECT id FROM world_businesses WHERE location_id = ?', [locationId])) throw err.conflict('地点已有店铺')
    if (!await one(tx, "SELECT id FROM world_actors WHERE id = ? AND world_id = ? AND owner_id = ? AND kind = 'ai'", [actorId, worldId, ownerId])) throw err.validation('请选择本世界的 AI 角色')
    const wallet = await one<{ actor_id: string; balance: number }>(tx, `SELECT w.actor_id, w.balance FROM world_wallets w JOIN world_actors a ON a.id = w.actor_id WHERE a.world_id = ? AND a.user_id = ? AND a.kind = 'user' FOR UPDATE OF w`, [worldId, ownerId])
    if (!wallet || wallet.balance < loc.property_amount) throw err.conflict('玩家余额不足')
    const id = randomUUID(), now = Date.now(), balance = wallet.balance - loc.property_amount
    await run(tx, 'UPDATE world_wallets SET balance = ?, total_expense = total_expense + ?, updated_at = ? WHERE actor_id = ?', [balance, loc.property_amount, now, wallet.actor_id])
    await run(tx, `INSERT INTO world_transactions (id, world_id, actor_id, kind, amount, balance_after, memo, idempotency_key, created_at) VALUES (?, ?, ?, 'property_claim', ?, ?, ?, ?, ?)`, [randomUUID(), worldId, wallet.actor_id, -loc.property_amount, balance, `认领 ${loc.name}`, `property-claim:${id}`, now])
    await run(tx, 'INSERT INTO world_property_claims (id, world_id, location_id, owner_id, actor_id, mode, amount, period, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [id, worldId, locationId, ownerId, actorId, loc.property_mode, loc.property_amount, loc.property_period, now])
    return { id, replayed: false }
  })
}
export async function proposeShop(db: DB, worldId: string, ownerId: string, actorId: string, claimId: string, input: unknown) {
  const parsed = proposalSchema.safeParse(input)
  if (!parsed.success) throw err.validation('店铺提案不合法')
  const result = await one(db, 'UPDATE world_property_claims SET proposal = ? WHERE id = ? AND world_id = ? AND owner_id = ? AND actor_id = ? AND business_id IS NULL RETURNING id', [JSON.stringify(parsed.data), claimId, worldId, ownerId, actorId])
  if (!result) throw err.notFound('没有分配给你的待开业地点')
  return parsed.data
}
export async function openShop(db: DB, worldId: string, ownerId: string, claimId: string) {
  return withTx(db, async tx => {
    await owned(tx, worldId, ownerId)
    const c = await one<Claim>(tx, 'SELECT * FROM world_property_claims WHERE id = ? AND world_id = ? AND owner_id = ? FOR UPDATE', [claimId, worldId, ownerId])
    if (!c) throw err.notFound('认领不存在')
    if (c.business_id) return { businessId: c.business_id, replayed: true }
    const proposal = proposalSchema.safeParse(c.proposal ? JSON.parse(c.proposal) : null)
    if (!proposal.success) throw err.conflict('尚无有效的店铺提案')
    if (await one(tx, 'SELECT id FROM world_businesses WHERE location_id = ?', [c.location_id])) throw err.conflict('地点已有店铺')
    const location = await one(tx, 'SELECT id FROM world_locations WHERE id = ? AND world_id = ? FOR UPDATE', [c.location_id, worldId])
    if (!location || await one(tx, 'SELECT id FROM world_actors WHERE home_location_id = ?', [c.location_id])) throw err.conflict('地点已成为角色住址，无法开业')
    await run(tx, "UPDATE world_locations SET kind = 'business', property_mode = NULL, property_amount = NULL, property_period = NULL WHERE id = ? AND world_id = ?", [c.location_id, worldId])
    const id = randomUUID(), p = proposal.data
    await run(tx, `INSERT INTO world_businesses (id, world_id, location_id, biz_key, name, kind, open_minute, close_minute, owner_actor_id, rent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`, [id, worldId, c.location_id, `claim:${c.id}`, p.name, p.kind, p.openMinute, p.closeMinute, c.actor_id])
    for (const [i, product] of p.products.entries()) await run(tx, `INSERT INTO world_products (id, world_id, business_id, prod_key, name, kind, price) VALUES (?, ?, ?, ?, ?, ?, ?)`, [randomUUID(), worldId, id, `product:${i}`, product.name, product.kind, product.price])
    await run(tx, 'UPDATE world_property_claims SET business_id = ? WHERE id = ?', [id, c.id])
    return { businessId: id, replayed: false }
  })
}
