import { MEMORY_RETRIEVAL } from '@nenochat/shared'
import { all, one, run, type DB } from '../db'
import { textRelevance } from '../services/memory-service'
import type { ImKind } from './protocol'

type PrivateScope = {
  connection_id: string
  persona_id: string
  kind: ImKind
  target_id: string
}

const scopeFilter = 'connection_id = ? AND persona_id = ? AND kind = ? AND target_id = ?'

function scopeParameters(scope: PrivateScope) {
  return [scope.connection_id, scope.persona_id, scope.kind, scope.target_id]
}

export async function privateMemoryFloor(db: DB, scope: PrivateScope): Promise<number> {
  const row = await one<{ floor: number }>(db, `
    SELECT COALESCE(MAX(valid_to), -1) AS floor FROM im_private_facts
    WHERE ${scopeFilter} AND valid_to IS NOT NULL`, scopeParameters(scope))
  return row?.floor ?? -1
}

export async function loadPrivateFacts(db: DB, scope: PrivateScope, query: string, receivedAt: number) {
  const rows = await all<{ content: string; sender_id: string }>(db, `
    SELECT content, sender_id FROM im_private_facts
    WHERE ${scopeFilter} AND valid_to IS NULL AND created_at <= ?
    ORDER BY created_at DESC, id DESC`, [...scopeParameters(scope), receivedAt])
  return rows.map((row) => ({
    row,
    relevance: textRelevance(query, row.content),
  })).sort((a, b) => b.relevance - a.relevance).map(({ row }) =>
    scope.kind === 'group' ? JSON.stringify({ 成员ID: row.sender_id, 记忆: row.content }) : row.content)
}

/** The caller holds the connection row lock and has already deduplicated and authorized the event. */
export async function rememberPrivateFact(db: DB, scope: PrivateScope, id: string, senderId: string, content: string) {
  const maxChars = MEMORY_RETRIEVAL.maxCharsPerItem
  const maxFacts = MEMORY_RETRIEVAL.maxItems
  if (!content || Array.from(content).length > maxChars) return `请用「/记住 内容」保存一条不超过 ${maxChars} 字的记忆。`
  const active = await all<{ sender_id: string; content: string }>(db, `
    SELECT sender_id, content FROM im_private_facts WHERE ${scopeFilter} AND valid_to IS NULL`, scopeParameters(scope))
  if (active.some((row) => row.sender_id === senderId && row.content === content)) return '这条记忆已经保存。'
  if (active.length >= maxFacts) return `当前会话最多保存 ${maxFacts} 条记忆。可用「/忘记」清除你曾保存的记忆。`
  await run(db, `
    INSERT INTO im_private_facts (id, connection_id, persona_id, kind, target_id, sender_id, content, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [id, ...scopeParameters(scope), senderId, content, Date.now()])
  return scope.kind === 'group' ? '已保存到本群的独立记忆，群成员可在本群问到这条内容。' : '已保存到这段私聊的独立记忆。'
}

/** Retiring notes also sets the floor below which the model can no longer reuse this scope's old turns. */
export async function forgetPrivateFacts(db: DB, scope: PrivateScope, senderId: string, argumentsText: string) {
  if (argumentsText) return '请只发送「/忘记」，清除你在当前会话保存的记忆。'
  const result = await run(db, `
    UPDATE im_private_facts SET valid_to = ?
    WHERE ${scopeFilter} AND sender_id = ? AND valid_to IS NULL`,
  [Date.now(), ...scopeParameters(scope), senderId])
  return result.changes ? '已清除你在当前会话保存的记忆，并重置会话的近期上下文。' : '你在当前会话没有保存的记忆。'
}

/** Call in the same transaction as the account-wide reset or persona deletion. */
export async function retirePrivateFactsForOwner(db: DB, ownerId: string, personaId?: string) {
  // Serialize with inbound memory commands. Lock in stable order for account-wide changes.
  const connections = await all<{ id: string }>(db,
    'SELECT id FROM im_connections WHERE owner_id = ? ORDER BY id FOR UPDATE', [ownerId])
  if (!connections.length) return
  await run(db, `
    UPDATE im_private_facts SET valid_to = ? WHERE valid_to IS NULL
      AND connection_id = ANY(?)${personaId ? ' AND persona_id = ?' : ''}`,
  [Date.now(), connections.map(({ id }) => id), ...(personaId ? [personaId] : [])])
}
