import type { WorldChatScene } from '@nenochat/shared'
import { all, one, type DB } from '../db'
import { err } from '../util/errors'
import { snapshotWorldClock, type WorldClockSource } from './world-clock'

interface SceneRow extends WorldClockSource {
  world_id: string
  self_location_id: string | null
  self_location_name: string | null
  companion_id: string | null
  actor_id: string | null
  actor_name: string | null
  actor_kind: string | null
  actor_location_id: string | null
  actor_location_name: string | null
  job_title: string | null
  npc_title: string | null
}

/** 只读聊天场景，不驱动作息、不查账，也不触碰地图的 reconcile。 */
export async function readWorldChatScene(db: DB, conversationId: string, userId: string): Promise<WorldChatScene | null> {
  const owner = await one<{ ai_owner_user_id: string | null }>(
    db,
    'SELECT ai_owner_user_id FROM conversations WHERE id = ?',
    [conversationId],
  )
  if (owner?.ai_owner_user_id !== userId) throw err.notFound('会话不存在')

  // 位置和在场名单在同一个数据库语句中读取，不因一次移动显示两套地点。
  const rows = await all<SceneRow>(db, `
    SELECT w.id AS world_id, self.location_id AS self_location_id, here.name AS self_location_name,
      w.tz, w.clock_mode, w.clock_rate, w.clock_anchor_real, w.clock_anchor_virtual,
      s.actor_id AS companion_id, actor.id AS actor_id, actor.name AS actor_name, actor.kind AS actor_kind,
      actor.location_id AS actor_location_id, there.name AS actor_location_name, actor.job_title,
      npc.title AS npc_title
    FROM ai_sessions s
    JOIN worlds w ON w.id = s.world_id AND w.owner_id = ?
    LEFT JOIN user_settings settings ON settings.user_id = w.owner_id
    LEFT JOIN world_actors self ON self.world_id = w.id AND self.user_id = w.owner_id
    LEFT JOIN world_locations here ON here.world_id = w.id AND here.id = self.location_id
    LEFT JOIN world_actors actor ON actor.world_id = w.id AND actor.id IS DISTINCT FROM self.id
    LEFT JOIN world_locations there ON there.world_id = w.id AND there.id = actor.location_id
    LEFT JOIN world_npcs npc ON npc.world_id = w.id AND npc.actor_id = actor.id
    WHERE s.conversation_id = ? AND COALESCE(settings.neno_world_enabled, 1) <> 0
  `, [userId, conversationId])
  const first = rows[0]
  if (!first) return null
  return {
    worldId: first.world_id,
    locationName: first.self_location_name,
    ...(first.clock_mode === 'virtual' ? { clock: snapshotWorldClock(first) } : {}),
    people: rows.flatMap((row) => {
      if (!row.actor_id || !row.actor_name) return []
      return [{
        actorId: row.actor_id,
        name: row.actor_name,
        role: row.npc_title || row.job_title || (row.actor_kind === 'ai' ? 'AI 角色' : '居民'),
        locationName: row.actor_location_name,
        present: row.self_location_name !== null && row.self_location_id === row.actor_location_id,
        canMention: row.actor_kind === 'npc' && row.actor_id !== row.companion_id,
      }]
    }).sort((a, b) => Number(b.present) - Number(a.present) || a.name.localeCompare(b.name, 'zh')),
  }
}
