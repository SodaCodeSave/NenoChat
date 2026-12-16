import type { AiMemoryItem, AiMemorySummary } from '@nenochat/shared'
import { MEMORY_SUMMARY, ulid } from '@nenochat/shared'
import { all, one, run, type Executor } from '../index'
import { now } from '../../util/clock'

/* ------------------------------ 记忆条目 ------------------------------ */

export interface MemoryItemRow {
  id: string
  owner_id: string
  scope: string
  scope_id: string
  persona_id: string | null
  kind: string
  content: string
  importance: number
  confidence: number
  embedding: string | null
  embedding_model: string | null
  source_message_id: string | null
  source_conversation_id: string | null
  valid_from: number
  valid_to: number | null
  last_used_at: number | null
  use_count: number
  status: string
  superseded_by: string | null
  created_at: number
  updated_at: number
}

/** 检索作用域：全局 / 角色 / 会话三路，按 OR 命中 */
export interface MemoryScopeRef {
  scope: string
  scopeId: string
}

export function parseEmbedding(raw: string | null): number[] | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed) || parsed.length === 0) return null
    return parsed.every((v) => typeof v === 'number') ? (parsed as number[]) : null
  } catch {
    return null
  }
}

export function mapItem(row: MemoryItemRow): AiMemoryItem {
  return {
    id: row.id,
    ownerId: row.owner_id,
    scope: row.scope as AiMemoryItem['scope'],
    scopeId: row.scope_id,
    personaId: row.persona_id,
    kind: row.kind as AiMemoryItem['kind'],
    content: row.content,
    importance: row.importance,
    confidence: row.confidence,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    lastUsedAt: row.last_used_at,
    useCount: row.use_count,
    status: row.status as AiMemoryItem['status'],
    sourceMessageId: row.source_message_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/** 拼 WHERE 片段与参数：作用域多路命中 */
function scopeClause(scopes: MemoryScopeRef[], params: unknown[]): string {
  if (scopes.length === 0) return 'FALSE'
  const parts = scopes.map((ref) => {
    params.push(ref.scope, ref.scopeId)
    return '(scope = ? AND scope_id = ?)'
  })
  return `(${parts.join(' OR ')})`
}

export async function countActive(db: Executor, ownerId: string, scopes: MemoryScopeRef[]): Promise<number> {
  const params: unknown[] = [ownerId]
  const clause = scopeClause(scopes, params)
  const row = await one<{ n: number }>(
    db,
    `SELECT COUNT(*)::int AS n FROM ai_memory_items
     WHERE owner_id = ? AND status = 'active' AND valid_to IS NULL AND ${clause}`,
    params,
  )
  return row?.n ?? 0
}

/** 全部生效记忆（候选较少时直接全量注入） */
export async function listActive(
  db: Executor,
  ownerId: string,
  scopes: MemoryScopeRef[],
  limit: number,
): Promise<MemoryItemRow[]> {
  const params: unknown[] = [ownerId]
  const clause = scopeClause(scopes, params)
  params.push(limit)
  return all<MemoryItemRow>(
    db,
    `SELECT * FROM ai_memory_items
     WHERE owner_id = ? AND status = 'active' AND valid_to IS NULL AND ${clause}
     ORDER BY importance DESC, updated_at DESC
     LIMIT ?`,
    params,
  )
}

/** 按重要度与新鲜度取的候选，保证 pinned / 高权重的记忆永远参与打分 */
export async function listTopByWeight(
  db: Executor,
  ownerId: string,
  scopes: MemoryScopeRef[],
  limit: number,
): Promise<MemoryItemRow[]> {
  const params: unknown[] = [ownerId]
  const clause = scopeClause(scopes, params)
  params.push(limit)
  return all<MemoryItemRow>(
    db,
    `SELECT * FROM ai_memory_items
     WHERE owner_id = ? AND status = 'active' AND valid_to IS NULL AND ${clause}
     ORDER BY (importance * 2 + confidence) DESC, updated_at DESC
     LIMIT ?`,
    params,
  )
}

/**
 * 常驻记忆：只按权重与创建时间取，不带任何本轮输入信息。
 * 创建时间做次序键是为了让新增条目排到末尾，已有条目的相对顺序不被打乱，
 * 这样跨轮渲染出来的字节保持一致，上游前缀缓存才能命中。
 */
export async function listCore(
  db: Executor,
  ownerId: string,
  scopes: MemoryScopeRef[],
  limit: number,
): Promise<MemoryItemRow[]> {
  const params: unknown[] = [ownerId]
  const clause = scopeClause(scopes, params)
  params.push(limit)
  return all<MemoryItemRow>(
    db,
    `SELECT * FROM ai_memory_items
     WHERE owner_id = ? AND status = 'active' AND valid_to IS NULL AND ${clause}
     ORDER BY (importance * 2 + confidence) DESC, created_at ASC
     LIMIT ?`,
    params,
  )
}

/**
 * 关键词候选：一次给一组检索词，任意一个命中就算候选，走 pg_trgm GIN 索引。
 * 检索词由调用方切好（中文二元组 / 拉丁单词），这样自然语言的问句也能召回；
 * 拿整句去 ILIKE 只能命中一字不差的复述，等于没有召回。
 */
export async function listByKeywords(
  db: Executor,
  ownerId: string,
  scopes: MemoryScopeRef[],
  terms: string[],
  limit: number,
): Promise<MemoryItemRow[]> {
  const cleaned = terms.map((term) => term.trim()).filter((term) => term.length >= 2)
  if (cleaned.length === 0) return []
  const params: unknown[] = [ownerId]
  const clause = scopeClause(scopes, params)
  const likes = cleaned.map((term) => `%${term.replace(/[%_\\]/g, '')}%`)
  params.push(likes, cleaned, limit)
  return all<MemoryItemRow>(
    db,
    `SELECT * FROM ai_memory_items
     WHERE owner_id = ? AND status = 'active' AND valid_to IS NULL AND ${clause}
       AND content ILIKE ANY(?::text[])
     ORDER BY (SELECT MAX(similarity(content, k)) FROM unnest(?::text[]) AS k) DESC
     LIMIT ?`,
    params,
  )
}

export interface InsertItemInput {
  ownerId: string
  scope: string
  scopeId: string
  personaId: string | null
  kind: string
  content: string
  importance: number
  confidence: number
  sourceMessageId?: string | null
  sourceConversationId?: string | null
  embedding?: number[] | null
  embeddingModel?: string | null
}

export async function insertItem(db: Executor, input: InsertItemInput): Promise<string> {
  const id = ulid()
  const ts = now()
  await run(
    db,
    `INSERT INTO ai_memory_items
       (id, owner_id, scope, scope_id, persona_id, kind, content, importance, confidence,
        embedding, embedding_model, source_message_id, source_conversation_id,
        valid_from, valid_to, last_used_at, use_count, status, superseded_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, 'active', NULL, ?, ?)`,
    [
      id,
      input.ownerId,
      input.scope,
      input.scopeId,
      input.personaId,
      input.kind,
      input.content,
      input.importance,
      input.confidence,
      input.embedding && input.embedding.length > 0 ? JSON.stringify(input.embedding) : null,
      input.embedding && input.embedding.length > 0 ? (input.embeddingModel ?? null) : null,
      input.sourceMessageId ?? null,
      input.sourceConversationId ?? null,
      ts,
      ts,
      ts,
    ],
  )
  return id
}

/**
 * 让一条记忆失效：保留内容与时间区间，只把它移出检索范围。
 * 这是「更新」与「忘记」的共同底层操作，永远不物理删除。
 */
export async function expireItem(
  db: Executor,
  id: string,
  opts: { supersededBy?: string | null; rejected?: boolean } = {},
): Promise<void> {
  const ts = now()
  await run(
    db,
    `UPDATE ai_memory_items
     SET valid_to = ?, superseded_by = ?, status = ?, updated_at = ?
     WHERE id = ? AND valid_to IS NULL`,
    [ts, opts.supersededBy ?? null, opts.rejected ? 'rejected' : 'active', ts, id],
  )
}

export async function updateItem(
  db: Executor,
  id: string,
  patch: { content?: string; kind?: string; importance?: number; confidence?: number },
): Promise<void> {
  await run(
    db,
    `UPDATE ai_memory_items
     SET content = COALESCE(?, content),
         kind = COALESCE(?, kind),
         importance = COALESCE(?, importance),
         confidence = COALESCE(?, confidence),
         updated_at = ?
     WHERE id = ?`,
    [patch.content ?? null, patch.kind ?? null, patch.importance ?? null, patch.confidence ?? null, now(), id],
  )
}

export async function setEmbedding(
  db: Executor,
  id: string,
  model: string,
  vector: number[],
): Promise<void> {
  await run(db, 'UPDATE ai_memory_items SET embedding = ?, embedding_model = ? WHERE id = ?', [
    JSON.stringify(vector),
    model,
    id,
  ])
}

/** 没有向量的记忆：换了模型或历史数据都会落到这里，按需补算 */
export async function listUnembedded(
  db: Executor,
  ownerId: string,
  model: string,
  limit: number,
): Promise<MemoryItemRow[]> {
  return all<MemoryItemRow>(
    db,
    `SELECT * FROM ai_memory_items
     WHERE owner_id = ? AND status = 'active' AND valid_to IS NULL
       AND (embedding IS NULL OR embedding_model IS DISTINCT FROM ?)
     ORDER BY updated_at DESC
     LIMIT ?`,
    [ownerId, model, limit],
  )
}

export async function findItem(db: Executor, id: string): Promise<MemoryItemRow | undefined> {
  return one<MemoryItemRow>(db, 'SELECT * FROM ai_memory_items WHERE id = ?', [id])
}

export async function findItems(db: Executor, ids: string[]): Promise<MemoryItemRow[]> {
  if (ids.length === 0) return []
  const placeholders = ids.map(() => '?').join(', ')
  return all<MemoryItemRow>(db, `SELECT * FROM ai_memory_items WHERE id IN (${placeholders})`, ids)
}

/** 同一作用域下是否已经存在完全相同的内容：客户端重复回传时用它做幂等 */
export async function hasActiveContent(
  db: Executor,
  ownerId: string,
  scopeId: string,
  content: string,
): Promise<boolean> {
  const row = await one<{ id: string }>(
    db,
    `SELECT id FROM ai_memory_items
     WHERE owner_id = ? AND scope_id = ? AND content = ? AND status = 'active' AND valid_to IS NULL
     LIMIT 1`,
    [ownerId, scopeId, content],
  )
  return Boolean(row)
}

/** 记一次使用：检索命中的记忆越用越容易被再次想起 */
export async function touchItems(db: Executor, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const ts = now()
  const placeholders = ids.map(() => '?').join(', ')
  await run(
    db,
    `UPDATE ai_memory_items SET last_used_at = ?, use_count = use_count + 1 WHERE id IN (${placeholders})`,
    [ts, ...ids],
  )
}

/** 轮次面板：在当前可读作用域内解析仍然有效的引用。 */
export async function listActiveByIds(
  db: Executor,
  ownerId: string,
  scopes: MemoryScopeRef[],
  ids: string[],
): Promise<MemoryItemRow[]> {
  const params: unknown[] = [ownerId]
  const clause = scopeClause(scopes, params)
  return all<MemoryItemRow>(
    db,
    `SELECT * FROM ai_memory_items
     WHERE owner_id = ? AND ${clause} AND status = 'active' AND valid_to IS NULL
       AND id = ANY(?::text[])`,
    [...params, ids],
  )
}

/** 面板用：某角色可读的全部记忆（含已被取代的历史，便于追溯） */
export async function listForPanel(
  db: Executor,
  ownerId: string,
  scopes: MemoryScopeRef[],
): Promise<MemoryItemRow[]> {
  const params: unknown[] = [ownerId]
  const clause = scopeClause(scopes, params)
  return all<MemoryItemRow>(
    db,
    `SELECT * FROM ai_memory_items
     WHERE owner_id = ? AND ${clause}
     ORDER BY (valid_to IS NULL) DESC, importance DESC, updated_at DESC
     LIMIT 500`,
    params,
  )
}

/* ------------------------------ 分层摘要 ------------------------------ */

interface SummaryRow {
  id: string
  conversation_id: string
  from_seq: number
  to_seq: number
  summary: string
  token_estimate: number
  model: string | null
  kind: string
  superseded_by: string | null
  created_at: number
}

export function mapSummary(row: SummaryRow): AiMemorySummary {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    fromSeq: row.from_seq,
    toSeq: row.to_seq,
    summary: row.summary,
    tokenEstimate: row.token_estimate,
    model: row.model,
    kind: row.kind === 'profile' ? 'profile' : 'rolling',
    supersededBy: row.superseded_by,
    createdAt: row.created_at,
  }
}

export async function listSummaryHeads(db: Executor, conversationId: string): Promise<AiMemorySummary[]> {
  const rows = await all<SummaryRow>(
    db,
    `SELECT * FROM ai_memory_summaries
     WHERE conversation_id = ? AND superseded_by IS NULL AND valid_to IS NULL
     ORDER BY kind DESC, to_seq DESC`,
    [conversationId],
  )
  return rows.map(mapSummary)
}

export async function activeProfile(db: Executor, conversationId: string): Promise<AiMemorySummary | null> {
  const row = await one<SummaryRow>(
    db,
    `SELECT * FROM ai_memory_summaries
     WHERE conversation_id = ? AND kind = 'profile' AND superseded_by IS NULL AND valid_to IS NULL
     ORDER BY to_seq DESC LIMIT 1`,
    [conversationId],
  )
  return row ? mapSummary(row) : null
}

/**
 * 写一条摘要并按类型控制保留数量：
 * rolling 留最近 N 条（近期细节），profile 只留 1 条（长期画像）。
 * 旧摘要不删除，只标记被谁取代，历史仍然可追溯。
 */
export async function insertSummary(
  db: Executor,
  input: {
    conversationId: string
    fromSeq: number
    toSeq: number
    summary: string
    tokenEstimate: number
    model?: string | null
    kind: 'rolling' | 'profile'
  },
): Promise<string> {
  const id = ulid()
  const keep = input.kind === 'profile' ? 1 : MEMORY_SUMMARY.rollingKeep

  await run(
    db,
    `INSERT INTO ai_memory_summaries
       (id, conversation_id, from_seq, to_seq, summary, token_estimate, model, kind, superseded_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    [
      id,
      input.conversationId,
      input.fromSeq,
      input.toSeq,
      input.summary,
      input.tokenEstimate,
      input.model ?? null,
      input.kind,
      now(),
    ],
  )

  const heads = await all<{ id: string }>(
    db,
    `SELECT id FROM ai_memory_summaries
     WHERE conversation_id = ? AND kind = ? AND superseded_by IS NULL AND valid_to IS NULL AND id <> ?
     ORDER BY to_seq DESC`,
    [input.conversationId, input.kind, id],
  )
  for (const head of heads.slice(keep - 1)) {
    await run(db, 'UPDATE ai_memory_summaries SET superseded_by = ? WHERE id = ?', [id, head.id])
  }
  return id
}

/** 最近一次压缩到哪个 seq：以摘要链头部为准，避免会话进度计数漂移 */
export async function lastCompactedSeq(db: Executor, conversationId: string): Promise<number> {
  const row = await one<{ seq: number | null }>(
    db,
    'SELECT MAX(to_seq) AS seq FROM ai_memory_summaries WHERE conversation_id = ? AND valid_to IS NULL',
    [conversationId],
  )
  return row?.seq ?? 0
}

/** 清空用户的 AI 记忆：条目与摘要都写失效墓碑，旧事实与整理游标一并作废 */
export async function forgetAll(db: Executor, ownerId: string, at: number): Promise<void> {
  await run(
    db,
    `UPDATE ai_memory_items
        SET valid_to = ?, status = 'rejected', updated_at = ?
      WHERE owner_id = ? AND status = 'active' AND valid_to IS NULL`,
    [at, at, ownerId],
  )
  await run(
    db,
    `UPDATE ai_memory_summaries
        SET valid_to = ?
      WHERE valid_to IS NULL
        AND conversation_id IN (
          SELECT id FROM conversations WHERE type = 'ai' AND ai_owner_user_id = ?
        )`,
    [at, ownerId],
  )
  await run(
    db,
    `UPDATE ai_memory_facts
        SET status = 'rejected', updated_at = ?
      WHERE status = 'active'
        AND conversation_id IN (
          SELECT id FROM conversations WHERE type = 'ai' AND ai_owner_user_id = ?
        )`,
    [at, ownerId],
  )
  await run(
    db,
    `DELETE FROM ai_memory_cursors
      WHERE scope = 'conversation' AND scope_id IN (
        SELECT id FROM conversations WHERE type = 'ai' AND ai_owner_user_id = ?
      )`,
    [ownerId],
  )
  await run(
    db,
    `UPDATE ai_sessions
        SET last_compacted_seq = 0, messages_since_compact = 0, updated_at = ?
      WHERE conversation_id IN (
        SELECT id FROM conversations WHERE type = 'ai' AND ai_owner_user_id = ?
      )`,
    [at, ownerId],
  )
}

/** 只清空某个会话作用域的记忆，角色与全局记忆不动 */
export async function forgetConversation(db: Executor, conversationId: string, at: number): Promise<void> {
  await run(
    db,
    `UPDATE ai_memory_items
        SET valid_to = ?, status = 'rejected', updated_at = ?
      WHERE scope = 'conversation' AND scope_id = ? AND status = 'active' AND valid_to IS NULL`,
    [at, at, conversationId],
  )
  await run(
    db,
    'UPDATE ai_memory_summaries SET valid_to = ? WHERE conversation_id = ? AND valid_to IS NULL',
    [at, conversationId],
  )
  await run(
    db,
    "UPDATE ai_memory_facts SET status = 'rejected', updated_at = ? WHERE conversation_id = ? AND status = 'active'",
    [at, conversationId],
  )
  await run(db, "DELETE FROM ai_memory_cursors WHERE scope = 'conversation' AND scope_id = ?", [conversationId])
  await run(
    db,
    'UPDATE ai_sessions SET last_compacted_seq = 0, messages_since_compact = 0, updated_at = ? WHERE conversation_id = ?',
    [at, conversationId],
  )
}
