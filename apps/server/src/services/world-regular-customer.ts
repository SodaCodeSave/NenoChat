import { one, type DB } from '../db'

/** Only a verified purchase whose product belongs to the same shop can be recalled. */
export async function lastShopPurchase(db: DB, worldId: string, actorId: string, businessId: string): Promise<string | null> {
  const row = await one<{ name: string }>(db, `
    SELECT p.name FROM world_transactions t
    JOIN world_products p ON p.id = t.product_id AND p.world_id = t.world_id AND p.business_id = t.business_id
    JOIN world_businesses b ON b.id = t.business_id AND b.world_id = t.world_id
    WHERE t.world_id = ? AND t.actor_id = ? AND t.business_id = ? AND t.kind = 'purchase'
    ORDER BY t.created_at DESC, t.id DESC LIMIT 1
  `, [worldId, actorId, businessId])
  return row?.name ?? null
}
