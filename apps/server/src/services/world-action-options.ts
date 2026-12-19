import { isOpenAt } from '@nenochat/shared'
import { one, type DB } from '../db'
import * as repo from '../db/repo/world'
import { err } from '../util/errors'
import { clockOf } from './world-clock'

/** Read only: do not call map/reconciliation or accept a suggestion from the caller. */
export async function readReceiptOptions(db: DB, input: { userId: string; worldId: string; messageId: string }) {
  const receipt = await one<{ meta: string | null }>(db, `SELECT m.meta FROM messages m
    JOIN ai_sessions s ON s.conversation_id = m.conversation_id
    JOIN conversations c ON c.id = m.conversation_id
    JOIN worlds w ON w.id = s.world_id
    WHERE m.id = ? AND w.id = ? AND w.owner_id = ? AND c.ai_owner_user_id = ?
      AND c.deleted_at IS NULL AND m.deleted_at IS NULL AND m.sender_type = 'system'
      AND m.sender_id IS NULL AND m.type = 'system'
      AND NOT EXISTS (SELECT 1 FROM message_user_deletions d WHERE d.message_id = m.id AND d.user_id = ?)`,
    [input.messageId, input.worldId, input.userId, input.userId, input.userId])
  let suggestion: unknown
  try { suggestion = receipt?.meta ? JSON.parse(receipt.meta)?.worldActionSuggestion : null } catch { suggestion = null }
  if (!suggestion || typeof suggestion !== 'object' ||
      (suggestion as { kind?: unknown }).kind !== 'open_shops' ||
      (suggestion as { worldId?: unknown }).worldId !== input.worldId) throw err.notFound('建议不存在')
  const world = await repo.findWorld(db, input.worldId)
  if (!world || world.owner_id !== input.userId) throw err.notFound('世界不存在')
  const [businesses, locations] = await Promise.all([repo.listBusinesses(db, world.id), repo.listLocations(db, world.id)])
  const names = new Map(locations.map(location => [location.id, location.name]))
  const minutes = clockOf(world).minutes
  return { options: businesses.filter(b => isOpenAt(b.open_minute, b.close_minute, minutes) && names.has(b.location_id))
    .map(b => ({ name: b.name, location: names.get(b.location_id)! })) }
}
