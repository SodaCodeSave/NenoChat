import { ulid } from '@nenochat/shared'
import { all, run, type DB } from '../db'
import { imGate } from './gate'
import type { Connection } from './store'

const PROACTIVE_EXPIRY_MS = 10 * 60_000

export interface ProactiveImInput {
  ownerId: string
  conversationId: string
  personaId: string
  segments: string[]
  messageIds: string[]
}

/** 把主动消息逐条排入该会话已绑定主人的外部 IM 发送队列。 */
export async function deliverProactiveToIm(db: DB, input: ProactiveImInput): Promise<number> {
  if (!input.segments.length) return 0
  const gate = await imGate(db)
  if (!gate.enabled) return 0
  const rows = await all<Connection>(db, `
    SELECT c.* FROM im_connections c JOIN users u ON u.id = c.owner_id
    WHERE c.owner_id = ? AND c.enabled AND c.bound_id IS NOT NULL AND u.status = 'active'
      AND COALESCE(c.owner_selected_conversation_id, c.conversation_id) = ?
    ORDER BY c.id`, [input.ownerId, input.conversationId])
  const now = Date.now()
  let queued = 0
  for (const row of rows) {
    if (row.silent) continue
    const target = row.bound_id!
    for (let index = 0; index < input.segments.length; index++) {
      const messageId = input.messageIds[index] ?? `${input.conversationId}:${now}:${index}`
      const inserted = await run(db, `
        INSERT INTO im_events (id, connection_id, kind, target_id, external_id, sender_id, sender_name,
          persona_id, connection_revision, policy_revision, scope, conversation_id, message_id, received_at,
          expires_at, input, reply, status)
        VALUES (?, ?, 'private', ?, ?, ?, NULL, ?, ?, 0, 'proactive', ?, NULL, ?, ?, NULL, ?, 'ready')
        ON CONFLICT DO NOTHING`, [
        ulid(), row.id, target, 'proactive:' + messageId, target, input.personaId, row.revision,
        input.conversationId, now + index, now + PROACTIVE_EXPIRY_MS, input.segments[index]!,
      ])
      queued += inserted.changes
    }
  }
  return queued
}
