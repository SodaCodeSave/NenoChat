import { randomUUID } from 'node:crypto'
import { all, one, run, type DB } from '../db'
import { withTx } from '../db/tx'
import { err } from '../util/errors'

type Household = { id: string; world_id: string; owner_id: string; home_location_id: string; player_actor_id: string; invited_actor_id: string; response: string; previous_home_location_id: string | null; previous_housing_tenure: string | null }

export async function listHouseholds(db: DB, worldId: string, ownerId: string) {
  if (!await one(db, 'SELECT id FROM worlds WHERE id = ? AND owner_id = ?', [worldId, ownerId])) throw err.notFound('世界不存在')
  const households = await all<Household>(db, 'SELECT * FROM world_households WHERE world_id = ? AND owner_id = ? ORDER BY created_at', [worldId, ownerId])
  const items = await all(db, 'SELECT i.* FROM world_household_items i JOIN world_households h ON h.id = i.household_id WHERE h.world_id = ? AND h.owner_id = ?', [worldId, ownerId])
  return { households, items }
}

export async function inviteHousehold(db: DB, input: { worldId: string; ownerId: string; homeId: string; playerId: string; actorId: string }) {
  return withTx(db, async (tx) => {
    const home = await one(tx, `SELECT l.id FROM world_locations l JOIN worlds w ON w.id = l.world_id
      WHERE l.id = ? AND l.world_id = ? AND l.kind = 'home' AND w.owner_id = ?
      AND EXISTS (SELECT 1 FROM world_actors a WHERE a.world_id = w.id AND a.owner_id = w.owner_id AND a.home_location_id = l.id AND a.housing_tenure = 'owned') FOR UPDATE OF l`, [input.homeId, input.worldId, input.ownerId])
    const player = await one(tx, "SELECT id FROM world_actors WHERE id = ? AND world_id = ? AND owner_id = ? AND user_id = ? AND kind = 'user'", [input.playerId, input.worldId, input.ownerId, input.ownerId])
    const actor = await one(tx, "SELECT id FROM world_actors WHERE id = ? AND world_id = ? AND owner_id = ? AND kind = 'ai'", [input.actorId, input.worldId, input.ownerId])
    if (!home || !player || !actor) throw err.notFound('住所或人物不存在')
    const id = randomUUID()
    await run(tx, 'INSERT INTO world_households (id, world_id, owner_id, home_location_id, player_actor_id, invited_actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, input.worldId, input.ownerId, input.homeId, input.playerId, input.actorId, Date.now()])
    return { id, response: 'pending' }
  })
}

export async function respondHousehold(db: DB, input: { worldId: string; ownerId: string; actorId: string; householdId: string; response: 'accepted' | 'declined' }) {
  return withTx(db, async (tx) => {
    const household = await one<Household>(tx, `SELECT h.* FROM world_households h
      JOIN worlds w ON w.id = h.world_id AND w.owner_id = h.owner_id
      JOIN world_locations l ON l.id = h.home_location_id AND l.world_id = h.world_id AND l.kind = 'home'
      JOIN world_actors p ON p.id = h.player_actor_id AND p.world_id = h.world_id AND p.owner_id = h.owner_id AND p.user_id = h.owner_id AND p.kind = 'user'
      JOIN world_actors a ON a.id = h.invited_actor_id AND a.world_id = h.world_id AND a.owner_id = h.owner_id AND a.kind = 'ai'
      WHERE h.id = ? AND h.world_id = ? AND h.owner_id = ? AND h.invited_actor_id = ? AND h.response = 'pending'
      AND EXISTS (SELECT 1 FROM world_actors o WHERE o.world_id = h.world_id AND o.owner_id = h.owner_id AND o.home_location_id = h.home_location_id AND o.housing_tenure = 'owned')
      FOR UPDATE OF h, a`, [input.householdId, input.worldId, input.ownerId, input.actorId])
    if (!household) return false
    if (input.response === 'accepted') {
      const active = await one(tx, "SELECT id FROM world_households WHERE world_id = ? AND invited_actor_id = ? AND response = 'accepted' AND id <> ?", [input.worldId, input.actorId, household.id])
      if (active) return false
      await run(tx, `UPDATE world_households SET previous_home_location_id = a.home_location_id, previous_housing_tenure = a.housing_tenure
        FROM world_actors a WHERE world_households.id = ? AND a.id = ?`, [household.id, input.actorId])
    }
    await run(tx, 'UPDATE world_households SET response = ? WHERE id = ?', [input.response, household.id])
    if (input.response === 'accepted') {
      await run(tx, `UPDATE world_actors SET housing_tenure = CASE WHEN home_location_id = ? THEN housing_tenure ELSE NULL END,
        home_location_id = ?, updated_at = ? WHERE id = ? AND world_id = ? AND owner_id = ? AND kind = 'ai'`,
      [household.home_location_id, household.home_location_id, Date.now(), input.actorId, input.worldId, input.ownerId])
    }
    return true
  })
}

export async function retireHousehold(db: DB, input: { worldId: string; ownerId: string; householdId: string; expected: 'pending' | 'accepted' }) {
  return withTx(db, async (tx) => {
    await one(tx, 'SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`inventory:${input.worldId}:${input.ownerId}`])
    const household = await one<Household>(tx, `SELECT h.* FROM world_households h JOIN worlds w ON w.id = h.world_id AND w.owner_id = h.owner_id
      WHERE h.id = ? AND h.world_id = ? AND h.owner_id = ? FOR UPDATE OF h`, [input.householdId, input.worldId, input.ownerId])
    if (!household) throw err.notFound('共同住所不存在')
    if ((household.response === 'withdrawn' && input.expected === 'pending') || (household.response === 'ended' && input.expected === 'accepted')) return { response: household.response }
    if (household.response === 'declined') throw err.notFound('共同住所不存在')
    if (household.response !== input.expected) throw err.conflict('共同住所状态已变更，请刷新后重试')
    if (household.response === 'pending') {
      await run(tx, "UPDATE world_households SET response = 'withdrawn' WHERE id = ?", [household.id])
      return { response: 'withdrawn' }
    }
    const items = await all<{ item_key: string; name: string; kind: string; quantity: number }>(tx, 'SELECT item_key, name, kind, quantity FROM world_household_items WHERE household_id = ? FOR UPDATE', [household.id])
    for (const item of items) {
      await run(tx, `INSERT INTO world_inventory (actor_id, item_key, name, kind, quantity, updated_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (actor_id, item_key) DO UPDATE SET quantity = world_inventory.quantity + EXCLUDED.quantity, updated_at = EXCLUDED.updated_at`, [household.player_actor_id, item.item_key, item.name, item.kind, item.quantity, Date.now()])
    }
    await run(tx, 'DELETE FROM world_household_items WHERE household_id = ?', [household.id])
    if (household.previous_home_location_id) {
      await run(tx, `UPDATE world_actors SET home_location_id = ?, housing_tenure = ?, updated_at = ?
        WHERE id = ? AND world_id = ? AND owner_id = ? AND home_location_id = ?
        AND EXISTS (SELECT 1 FROM world_locations WHERE id = ? AND world_id = ? AND kind = 'home')`,
      [household.previous_home_location_id, household.previous_housing_tenure, Date.now(), household.invited_actor_id, input.worldId, input.ownerId, household.home_location_id, household.previous_home_location_id, input.worldId])
    }
    await run(tx, "UPDATE world_households SET response = 'ended' WHERE id = ?", [household.id])
    return { response: 'ended' }
  })
}

export async function transferHouseholdItem(db: DB, input: { worldId: string; ownerId: string; householdId: string; itemKey: string; quantity: number; storage: 'decoration' | 'locker'; direction: 'put' | 'take' }) {
  return withTx(db, async (tx) => {
    // Inventory actions use the same lock: concurrent transfers cannot create stock.
    await one(tx, 'SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`inventory:${input.worldId}:${input.ownerId}`])
    const household = await one<Household>(tx, `SELECT h.* FROM world_households h JOIN worlds w ON w.id = h.world_id
      JOIN world_locations l ON l.id = h.home_location_id AND l.world_id = h.world_id AND l.kind = 'home'
      JOIN world_actors p ON p.id = h.player_actor_id AND p.world_id = h.world_id AND p.user_id = h.owner_id
      JOIN world_actors a ON a.id = h.invited_actor_id AND a.world_id = h.world_id AND a.owner_id = h.owner_id AND a.kind = 'ai'
      WHERE h.id = ? AND h.world_id = ? AND h.owner_id = ? AND w.owner_id = ? AND h.response = 'accepted' FOR UPDATE OF h`, [input.householdId, input.worldId, input.ownerId, input.ownerId])
    if (!household) throw err.notFound('已确认的共同住所不存在')
    const ts = Date.now()
    if (input.direction === 'put') {
      const item = await one<{ name: string; kind: string; quantity: number }>(tx, 'SELECT name, kind, quantity FROM world_inventory WHERE actor_id = ? AND item_key = ? FOR UPDATE', [household.player_actor_id, input.itemKey])
      if (!item || item.quantity < input.quantity) throw err.validation('物品数量不足')
      await run(tx, 'UPDATE world_inventory SET quantity = quantity - ?, updated_at = ? WHERE actor_id = ? AND item_key = ?', [input.quantity, ts, household.player_actor_id, input.itemKey])
      await run(tx, `INSERT INTO world_household_items (household_id, item_key, name, kind, storage, quantity) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (household_id, item_key, storage) DO UPDATE SET quantity = world_household_items.quantity + EXCLUDED.quantity`, [household.id, input.itemKey, item.name, item.kind, input.storage, input.quantity])
    } else {
      const item = await one<{ name: string; kind: string; quantity: number }>(tx, 'SELECT name, kind, quantity FROM world_household_items WHERE household_id = ? AND item_key = ? AND storage = ? FOR UPDATE', [household.id, input.itemKey, input.storage])
      if (!item || item.quantity < input.quantity) throw err.validation('物品数量不足')
      if (item.quantity === input.quantity) await run(tx, 'DELETE FROM world_household_items WHERE household_id = ? AND item_key = ? AND storage = ?', [household.id, input.itemKey, input.storage])
      else await run(tx, 'UPDATE world_household_items SET quantity = quantity - ? WHERE household_id = ? AND item_key = ? AND storage = ?', [input.quantity, household.id, input.itemKey, input.storage])
      await run(tx, `INSERT INTO world_inventory (actor_id, item_key, name, kind, quantity, updated_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (actor_id, item_key) DO UPDATE SET quantity = world_inventory.quantity + EXCLUDED.quantity, updated_at = EXCLUDED.updated_at`, [household.player_actor_id, input.itemKey, item.name, item.kind, input.quantity, ts])
    }
    return { ok: true }
  })
}
