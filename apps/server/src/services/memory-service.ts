import {
  MEMORY_COMPACT,
  MEMORY_KIND_LABELS,
  MEMORY_RETRIEVAL,
  MEMORY_SUMMARY,
  MemoryKind,
  MemoryScope,
  buildMemoryConsolidationPrompt,
  estimateTokens,
  type AiMemoryItem,
  type ChatMessage,
  type MemoryContext,
  type PersonaRelationship,
} from '@nenochat/shared'
import type { DB, Executor } from '../db'
import { all, one, run } from '../db'
import { withTx } from '../db/tx'
import * as aiRepo from '../db/repo/ai'
import * as memoryRepo from '../db/repo/memory'
import type { MemoryItemRow } from '../db/repo/memory'
import { cosine, embedTexts, type EmbeddingTarget } from './embedding-service'
import { err } from '../util/errors'
import { now } from '../util/clock'

/**
 * 记忆服务：读写两条链路都在这里。
 * 读 = 作用域合并 → 候选召回 → 三路打分 → 预算内切分「常驻 / 相关」；
 * 写 = 抽取候选 → 与已有记忆比对 → ADD/UPDATE/DROP 落库。
 * 向量只做加分项：没配 embedding 模型时整条链路自动退回关键词 + 权重排序。
 */

export const DAY_MS = 86_400_000

/** 记忆作用域集合：全局用户档案 + 这个角色 + 这个会话 */
export function scopesFor(ownerId: string, personaId: string | null, conversationId: string): memoryRepo.MemoryScopeRef[] {
  const scopes: memoryRepo.MemoryScopeRef[] = [
    { scope: MemoryScope.Global, scopeId: ownerId },
    { scope: MemoryScope.Conversation, scopeId: conversationId },
  ]
  if (personaId) scopes.push({ scope: MemoryScope.Persona, scopeId: personaId })
  return scopes
}

/* ------------------------------- 打分 ------------------------------- */

/**
 * 把一句话切成检索词：中文取二元组，拉丁取单词。
 * 中文没有空格，整句匹配不上任何东西；二元组能把「团子最近掉毛吗」拆到「团子」「掉毛」。
 */
export function queryTerms(query: string, limit = 12): string[] {
  const text = query.trim().toLowerCase()
  if (!text) return []
  const terms: string[] = []
  const push = (term: string): void => {
    if (term.length >= 2 && !terms.includes(term)) terms.push(term)
  }
  // 拉丁词信息量高，排在前面，数量上限时才不会被中文二元组挤掉
  for (const word of text.match(/[a-z0-9]{2,}/g) ?? []) push(word)
  const han = text.replace(/[^\u4e00-\u9fa5]/g, '')
  if (han.length >= 2 && han.length <= 4) push(han)
  else for (let i = 0; i < han.length - 1; i++) push(han.slice(i, i + 2))
  return terms.slice(0, limit)
}

/**
 * 相关性：有同模型向量就用余弦，否则用字符二元组重合度。
 * 中文没有空格，二元组比按词切更稳；英文按词切。
 */
export function textRelevance(query: string, content: string): number {
  const q = query.trim().toLowerCase()
  const c = content.trim().toLowerCase()
  if (!q || !c) return 0
  if (c.includes(q)) return 1

  const grams = (text: string): Set<string> => {
    const set = new Set<string>()
    const latin = text.match(/[a-z0-9]{2,}/g) ?? []
    for (const word of latin) set.add(word)
    const han = text.replace(/[^\u4e00-\u9fa5]/g, '')
    for (let i = 0; i < han.length - 1; i++) set.add(han.slice(i, i + 2))
    return set
  }

  const qg = grams(q)
  if (qg.size === 0) return 0
  const cg = grams(c)
  let hit = 0
  for (const gram of qg) if (cg.has(gram)) hit += 1
  const gramRatio = hit / qg.size

  // 英文词比中文二元组信息量高得多：命中一个专有名词就该显著加分
  const latinOf = (text: string): string[] => text.match(/[a-z0-9]{3,}/g) ?? []
  const qLatin = latinOf(q)
  if (qLatin.length === 0) return Math.min(1, gramRatio)
  const matched = qLatin.filter((word) => c.includes(word)).length
  return Math.min(1, 0.6 * gramRatio + 0.4 * (matched / qLatin.length))
}

export interface ScoreInput {
  relevance: number
  ageDays: number
  importance: number
}

/** 三路加权：相关度为主，时间衰减与重要度做修正 */
export function scoreMemory(input: ScoreInput): number {
  const recency = Math.pow(0.5, Math.max(0, input.ageDays) / MEMORY_RETRIEVAL.recencyHalfLifeDays)
  return (
    MEMORY_RETRIEVAL.weightRelevance * clamp01(input.relevance) +
    MEMORY_RETRIEVAL.weightRecency * recency +
    MEMORY_RETRIEVAL.weightImportance * clamp01(input.importance)
  )
}

export interface Rankable {
  importance: number
  score: number
}

/**
 * 排序：置顶（importance=1）是硬优先级，压过一切打分；
 * 其余按分数降序。用户手动置顶的意图不该被时间衰减稀释掉。
 */
export function compareRanked(a: Rankable, b: Rankable): number {
  const pin = Number(isPinned(b)) - Number(isPinned(a))
  return pin !== 0 ? pin : b.score - a.score
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

export function isPinned(item: { importance: number }): boolean {
  return item.importance >= 0.95
}

/* ------------------------------- 读链路 ------------------------------- */

export interface LoadMemoryInput {
  ownerId: string
  personaId: string | null
  conversationId: string
  /** 本轮用户输入：只用它做相关性判断，不会因此写入任何东西 */
  query: string
  /** 向量模型；为 null 时纯关键词打分 */
  embedding?: EmbeddingTarget | null
  /** 常驻记忆条数上限 */
  coreLimit?: number
  /** 相关记忆条数上限 */
  relevantLimit?: number
}

interface ScoredRow {
  row: MemoryItemRow
  importance: number
  score: number
}

/**
 * 组装一次对话的记忆上下文。
 * 常驻块按权重取、与本轮输入无关，字节跨轮稳定，可被上游前缀缓存复用；
 * 相关块按本轮输入召回，只放常驻块之外的高分条目，注入在易变区。
 * 候选少时全量注入，省掉一次 embedding 调用。
 */
export async function loadMemory(db: Executor, input: LoadMemoryInput): Promise<MemoryContext> {
  const scopes = scopesFor(input.ownerId, input.personaId, input.conversationId)
  const heads = await memoryRepo.listSummaryHeads(db, input.conversationId)
  const profile = heads.find((item) => item.kind === 'profile')?.summary ?? null
  const summaries = heads
    .filter((item) => item.kind === 'rolling')
    .sort((a, b) => a.toSeq - b.toSeq)

  const total = await memoryRepo.countActive(db, input.ownerId, scopes)
  if (total === 0) return { profile, summaries, core: [], relevant: [] }

  const coreLimit = input.coreLimit ?? 4
  const relevantLimit = input.relevantLimit ?? Math.max(0, MEMORY_RETRIEVAL.maxItems - coreLimit)

  if (total <= MEMORY_RETRIEVAL.inlineAllBelow) {
    const rows = await memoryRepo.listActive(db, input.ownerId, scopes, MEMORY_RETRIEVAL.maxItems)
    return { profile, summaries, core: rows.map(memoryRepo.mapItem), relevant: [] }
  }

  // 常驻块只按权重取，与本轮话题无关：它排在历史之前，成员或顺序一抖，
  // 后面整段历史的前缀缓存就一起作废，代价比「可能漏掉一条相关记忆」大得多。
  const coreRows = await memoryRepo.listCore(db, input.ownerId, scopes, coreLimit)
  const coreIds = new Set(coreRows.map((row) => row.id))

  const recalled = await memoryRepo.listByKeywords(
    db,
    input.ownerId,
    scopes,
    queryTerms(input.query),
    MEMORY_RETRIEVAL.candidates,
  )

  // 召回本来就没几条时，向量只能微调排序，不值一次 embedding 请求的钱和延迟
  const queryVector =
    recalled.length >= MEMORY_RETRIEVAL.vectorMinCandidates
      ? await embedQuery(input.embedding, input.query)
      : null
  const scored: ScoredRow[] = []
  const ts = now()
  for (const row of recalled) {
    // 已在常驻块里的不再参与排序，避免同一句话注入两遍
    if (coreIds.has(row.id)) continue
    const stored = memoryRepo.parseEmbedding(row.embedding)
    const useVector =
      queryVector &&
      stored &&
      row.embedding_model !== null &&
      row.embedding_model === input.embedding?.model &&
      stored.length === queryVector.length
    const relevance = useVector ? Math.max(0, cosine(queryVector, stored)) : textRelevance(input.query, row.content)
    scored.push({
      row,
      importance: row.importance,
      score: scoreMemory({
        relevance,
        ageDays: (ts - row.created_at) / DAY_MS,
        importance: row.importance,
      }),
    })
  }
  scored.sort(compareRanked)

  const relevantRows = scored.slice(0, relevantLimit)

  // 命中过的记忆记一次使用：越常被想起的越容易被再次想起
  const touched = relevantRows.map((entry) => entry.row.id)
  if (touched.length > 0) {
    void memoryRepo.touchItems(db, touched).catch(() => undefined)
  }

  return {
    profile,
    summaries,
    core: coreRows.map((row) => memoryRepo.mapItem(row)),
    relevant: relevantRows.map((entry) => memoryRepo.mapItem(entry.row)),
  }
}

/** 单条 query 的向量：失败直接返回 null，不影响后续关键词打分 */
async function embedQuery(target: EmbeddingTarget | null | undefined, query: string): Promise<number[] | null> {
  if (!target) return null
  const trimmed = query.trim()
  if (trimmed.length < 2) return null
  // 检索在主链路上：向量只是加分项，等太久不如直接退回关键词打分
  const [vector] = await embedTexts(target, [trimmed], 2_500)
  return vector ?? null
}

/**
 * 主动消息 / 动态用的纯文本记忆摘要：长期画像 + 最近一段摘要 + 权重最高的条目。
 * 这里没有「本轮输入」可参照，所以不做相关性检索，只按权重取。
 */
export async function buildMemoryDigest(
  db: Executor,
  input: { ownerId: string; personaId: string | null; conversationId: string; limit?: number },
): Promise<string> {
  const scopes = scopesFor(input.ownerId, input.personaId, input.conversationId)
  const heads = await memoryRepo.listSummaryHeads(db, input.conversationId)
  const profile = heads.find((item) => item.kind === 'profile')?.summary ?? ''
  const rolling = heads
    .filter((item) => item.kind === 'rolling')
    .sort((a, b) => b.toSeq - a.toSeq)[0]

  const rows = await memoryRepo.listTopByWeight(db, input.ownerId, scopes, input.limit ?? 10)
  return [
    profile.trim(),
    rolling?.summary.trim() ?? '',
    ...rows.map(
      (row) => `- [${MEMORY_KIND_LABELS[row.kind as keyof typeof MEMORY_KIND_LABELS] ?? '记忆'}] ${row.content}`,
    ),
  ]
    .filter((line) => line.length > 0)
    .join('\n')
}

/* ------------------------------- 写链路 ------------------------------- */

export interface ConsolidateInput {
  ownerId: string
  personaId: string
  personaName: string
  conversationId: string
  /** 待整理的对话原文，一行一句，已带说话人 */
  transcript: string
  /** 这段对话在 messages 表里的起点与终点 seq */
  fromSeq: number
  toSeq: number
  /** 向量模型；为 null 时新记忆不带向量 */
  embedding?: EmbeddingTarget | null
  /** 关系系统开启时传当前关系，模型会一并给出更新后的关系 */
  currentRelationship?: PersonaRelationship | null
  /** 群聊只沉淀记忆条目，不产出会话摘要 */
  writeSummary?: boolean
  /**
   * 只写全局作用域：关闭扮演后没有「某个角色的私事」这回事，
   * 条目一律挂到用户身上，跨会话共享。
   */
  globalScopeOnly?: boolean
  /** 调用上游模型取 JSON，由 ai-service 注入，避免这里反向依赖 ai-service */
  chat: (messages: ChatMessage[]) => Promise<string>
}

export interface ConsolidationResult {
  summaryWritten: boolean
  profileWritten: boolean
  added: number
  updated: number
  dropped: number
  relationship: { stage: string; description: string } | null
}

interface ConsolidationPayload {
  summary?: string
  profile?: string
  items?: Array<{
    op?: string
    id?: string
    scope?: string
    kind?: string
    content?: string
    importance?: number
  }>
  relationship?: { stage?: string; description?: string }
}

const KINDS = new Set<string>(Object.values(MemoryKind))
const SCOPES = new Set<string>(Object.values(MemoryScope))

/**
 * 整理一个压缩批次：先取已有相关记忆给模型参照，再按 ADD/UPDATE/DROP 落库。
 * 任何一步失败都只记日志不抛，压缩是后台任务，不能把主对话链路拖垮。
 */
export async function consolidateMemory(db: DB, input: ConsolidateInput): Promise<ConsolidationResult> {
  const result: ConsolidationResult = {
    summaryWritten: false,
    profileWritten: false,
    added: 0,
    updated: 0,
    dropped: 0,
    relationship: null,
  }

  const scopes = scopesFor(input.ownerId, input.personaId, input.conversationId)
  const profileRow = await memoryRepo.activeProfile(db, input.conversationId)
  // 已有记忆只挑和这段对话相关的：塞 30 条无关条目既费 token，
  // 又让模型容易把不相干的事 update 到别人头上。再补几条高权重条目，保证核心记忆的 id 在场。
  const limit = MEMORY_COMPACT.existingForConsolidation
  const related = await memoryRepo.listByKeywords(
    db,
    input.ownerId,
    scopes,
    queryTerms(input.transcript.slice(0, 2_000)),
    limit,
  )
  const existing =
    related.length >= limit
      ? related
      : uniqueById([...related, ...(await memoryRepo.listTopByWeight(db, input.ownerId, scopes, limit))]).slice(
          0,
          limit,
        )

  const prompt = buildMemoryConsolidationPrompt({
    previousProfile: profileRow?.summary ?? null,
    transcript: input.transcript,
    existing: existing.map((row) => ({ id: row.id, kind: row.kind, content: row.content })),
    currentRelationship: input.currentRelationship,
  })

  const raw = await input.chat(prompt)
  const payload = parsePayload(raw)
  const writes = (payload.items ?? [])
    .filter((item) => typeof item.content === 'string' && item.content.trim().length > 0)
    .slice(0, MEMORY_RETRIEVAL.maxWritePerBatch)

  // 新内容先批量向量化，落库时一次带上，避免后续补算
  const vectors = new Map<string, number[]>()
  if (input.embedding && writes.length > 0) {
    const texts = writes.map((item) => item.content!.trim())
    const embedded = await embedTexts(input.embedding, texts)
    embedded.forEach((vector, index) => {
      if (vector) vectors.set(texts[index]!, vector)
    })
  }

  const writeSummary = input.writeSummary !== false
  await withTx(db, async (tx) => {
    if (writeSummary && payload.summary?.trim()) {
      await memoryRepo.insertSummary(tx, {
        conversationId: input.conversationId,
        fromSeq: input.fromSeq,
        toSeq: input.toSeq,
        summary: payload.summary.trim().slice(0, MEMORY_SUMMARY.summaryMaxChars),
        tokenEstimate: estimateTokens(payload.summary.trim()),
        kind: 'rolling',
      })
      result.summaryWritten = true
    }

    if (writeSummary && payload.profile?.trim() && payload.profile.trim() !== (profileRow?.summary ?? '')) {
      await memoryRepo.insertSummary(tx, {
        conversationId: input.conversationId,
        fromSeq: input.fromSeq,
        toSeq: input.toSeq,
        summary: payload.profile.trim().slice(0, MEMORY_SUMMARY.profileMaxChars),
        tokenEstimate: estimateTokens(payload.profile.trim()),
        kind: 'profile',
      })
      result.profileWritten = true
    }

    for (const item of writes) {
      const content = item.content!.trim().slice(0, 500)
      const kind = KINDS.has(item.kind ?? '') ? item.kind! : MemoryKind.Profile
      const importance = clamp01(item.importance ?? 0.5)
      const target = existing.find((row) => row.id === item.id)

      if (item.op === 'drop' && target) {
        await memoryRepo.expireItem(tx, target.id, { rejected: true })
        result.dropped += 1
        continue
      }

      if (item.op === 'update' && target) {
        // 关闭扮演后一律落到全局：否则更新一条角色私有记忆会把它继续困在 persona 作用域里
        const targetScope = input.globalScopeOnly ? MemoryScope.Global : target.scope
        const newId = await memoryRepo.insertItem(tx, {
          ownerId: input.ownerId,
          scope: targetScope,
          scopeId: input.globalScopeOnly ? input.ownerId : target.scope_id,
          personaId: target.persona_id ?? input.personaId,
          kind,
          content,
          importance,
          confidence: target.confidence,
          sourceConversationId: input.conversationId,
          embedding: vectors.get(content) ?? null,
          embeddingModel: vectors.has(content) ? (input.embedding?.model ?? null) : null,
        })
        await memoryRepo.expireItem(tx, target.id, { supersededBy: newId })
        result.updated += 1
        continue
      }

      const scope = input.globalScopeOnly
        ? MemoryScope.Global
        : SCOPES.has(item.scope ?? '')
          ? item.scope!
          : MemoryScope.Persona
      await memoryRepo.insertItem(tx, {
        ownerId: input.ownerId,
        scope,
        scopeId: scopeIdOf(scope, input),
        personaId: input.personaId,
        kind,
        content,
        importance,
        confidence: 0.7,
        sourceConversationId: input.conversationId,
        embedding: vectors.get(content) ?? null,
        embeddingModel: vectors.has(content) ? (input.embedding?.model ?? null) : null,
      })
      result.added += 1
    }
  })

  if (typeof payload.relationship?.description === 'string' && payload.relationship.description.trim()) {
    result.relationship = {
      stage: typeof payload.relationship.stage === 'string' ? payload.relationship.stage : 'stranger',
      description: payload.relationship.description.trim().slice(0, 500),
    }
  }
  return result
}

function scopeIdOf(scope: string, input: ConsolidateInput): string {
  if (scope === MemoryScope.Global) return input.ownerId
  if (scope === MemoryScope.Conversation) return input.conversationId
  return input.personaId
}

/** 按 id 去重并保留先出现的：相关召回优先于重量级补位 */
function uniqueById(rows: MemoryItemRow[]): MemoryItemRow[] {
  const seen = new Set<string>()
  const out: MemoryItemRow[] = []
  for (const row of rows) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    out.push(row)
  }
  return out
}

/**
 * 整理批次按字符预算裁剪：从最早一条往后取，装满就停，剩下的留到下一批。
 * 必须从旧到新，因为整理游标是按顺序前进的——从尾部截会把中间那段永久跳过。
 * 预算再紧也至少保留一批条数，否则触发阈值永远够不到。
 */
export function trimTranscript<T extends { content: string }>(rows: T[]): T[] {
  if (rows.length === 0) return rows
  const per = MEMORY_COMPACT.transcriptCharsPerMessage
  const total = MEMORY_COMPACT.transcriptChars
  let keep = 0
  let used = 0
  for (const row of rows) {
    used += Math.min(row.content.length, per)
    if (used > total) break
    keep += 1
  }
  const floor = Math.min(rows.length, MEMORY_COMPACT.messagesSinceCompact)
  return rows.slice(0, Math.max(keep, floor))
}

/** 整理时一条消息渲染成一行：单条超长先截断，粘贴的日志不该占掉整段原文 */
export function transcriptLine(speaker: string, content: string): string {
  return `${speaker}：${content.slice(0, MEMORY_COMPACT.transcriptCharsPerMessage)}`
}

/** 模型偶尔裹代码块或带解释，尽量把第一段 JSON 抠出来 */
export function parsePayload(raw: string): ConsolidationPayload {
  const text = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  try {
    return JSON.parse(text) as ConsolidationPayload
  } catch {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1)) as ConsolidationPayload
      } catch {
        return {}
      }
    }
    return {}
  }
}

/* ------------------------------ 面板与治理 ------------------------------ */

export interface MemoryPanelData {
  profile: string | null
  summaries: Array<{ id: string; summary: string; kind: string; toSeq: number; createdAt: number }>
  items: AiMemoryItem[]
  /** 向量检索是否可用，前端据此提示「未配置向量模型」 */
  vectorEnabled: boolean
}

export async function listMemoryForPanel(
  db: Executor,
  input: { ownerId: string; personaId: string | null; conversationId: string },
): Promise<MemoryPanelData> {
  const scopes = scopesFor(input.ownerId, input.personaId, input.conversationId)
  const heads = await memoryRepo.listSummaryHeads(db, input.conversationId)
  const rows = await memoryRepo.listForPanel(db, input.ownerId, scopes)
  const settings = await aiRepo.readGlobalSettings(db, input.ownerId)
  return {
    profile: heads.find((item) => item.kind === 'profile')?.summary ?? null,
    summaries: heads
      .filter((item) => item.kind === 'rolling')
      .sort((a, b) => b.toSeq - a.toSeq)
      .map((item) => ({
        id: item.id,
        summary: item.summary,
        kind: item.kind,
        toSeq: item.toSeq,
        createdAt: item.createdAt,
      })),
    items: rows.map(memoryRepo.mapItem),
    vectorEnabled: Boolean(settings.embeddingModel),
  }
}

/** 用户手动改一条记忆；pin 就是把 importance 拉到 1 */
export async function updateMemoryItem(
  db: Executor,
  input: { ownerId: string; itemId: string; patch: { content?: string; kind?: string; importance?: number } },
): Promise<void> {
  const row = await memoryRepo.findItem(db, input.itemId)
  if (!row || row.owner_id !== input.ownerId) throw err.notFound('记忆不存在')
  await memoryRepo.updateItem(db, input.itemId, input.patch)
}

/** 用户让某条记忆失效：不物理删除，保留历史可追溯 */
export async function rejectMemoryItem(db: Executor, input: { ownerId: string; itemId: string }): Promise<void> {
  const row = await memoryRepo.findItem(db, input.itemId)
  if (!row || row.owner_id !== input.ownerId) throw err.notFound('记忆不存在')
  await memoryRepo.expireItem(db, input.itemId, { rejected: true })
}

/* ------------------------------ 群聊游标 ------------------------------ */

export async function lastCursor(db: Executor, scope: string, scopeId: string): Promise<number> {
  const row = await one<{ last_seq: number }>(
    db,
    'SELECT last_seq FROM ai_memory_cursors WHERE scope = ? AND scope_id = ?',
    [scope, scopeId],
  )
  return row?.last_seq ?? 0
}

export async function setCursor(db: Executor, scope: string, scopeId: string, seq: number): Promise<void> {
  await run(
    db,
    `INSERT INTO ai_memory_cursors (scope, scope_id, last_seq, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(scope, scope_id) DO UPDATE SET last_seq = excluded.last_seq, updated_at = excluded.updated_at`,
    [scope, scopeId, seq, now()],
  )
}

export interface GroupConsolidationInput {
  ownerId: string
  personaId: string
  personaName: string
  conversationId: string
  userNameOf: (senderId: string | null) => string
  embedding?: EmbeddingTarget | null
  /** 攒够多少条群消息才整理；群聊噪音大，默认比单聊翻倍 */
  minMessages?: number
  chat: (messages: ChatMessage[]) => Promise<string>
}

/**
 * 群聊记忆沉淀：按游标取尚未整理的群消息，攒够一批再整理。
 * 群聊不产出会话摘要（没有单聊那种「上下文接续」需求），只沉淀记忆条目。
 */
export async function consolidateGroupIfDue(db: DB, input: GroupConsolidationInput): Promise<boolean> {
  const cursor = await lastCursor(db, 'conversation', input.conversationId)
  const rows = await all<{ seq: number; sender_id: string | null; content: string }>(
    db,
    `SELECT seq, sender_id, content FROM messages
     WHERE conversation_id = ? AND seq > ? AND deleted_at IS NULL AND content <> ''
       AND NOT EXISTS (SELECT 1 FROM message_user_deletions d WHERE d.message_id = messages.id AND d.user_id = ?)
     ORDER BY seq ASC LIMIT ?`,
    [input.conversationId, cursor, input.ownerId, MEMORY_COMPACT.batchMessages],
  )
  if (rows.length < (input.minMessages ?? MEMORY_COMPACT.messagesSinceCompact)) return false

  // 字符预算按批次裁：超出的留到下一轮，游标只推进到实际整理过的那条
  const batch = trimTranscript(rows)
  const transcript = batch.map((row) => transcriptLine(input.userNameOf(row.sender_id), row.content)).join('\n')
  const lastSeq = batch[batch.length - 1]!.seq

  await consolidateMemory(db, {
    ownerId: input.ownerId,
    personaId: input.personaId,
    personaName: input.personaName,
    conversationId: input.conversationId,
    transcript,
    fromSeq: batch[0]!.seq,
    toSeq: lastSeq,
    embedding: input.embedding,
    writeSummary: false,
    chat: input.chat,
  })
  await setCursor(db, 'conversation', input.conversationId, lastSeq)
  return true
}
