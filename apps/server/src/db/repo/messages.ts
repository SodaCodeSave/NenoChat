import type { Message, MessageMeta, MessageType, SenderType } from '@nenochat/shared'
import { momentSharePreview, ulid } from '@nenochat/shared'
import { all, one, run, type Executor } from '../index'

export interface MessageRow {
  id: string
  conversation_id: string
  sender_id: string | null
  sender_type: string
  type: string
  content: string
  meta: string | null
  reply_to_id: string | null
  seq: number
  client_nonce: string | null
  ai_generation_id: string | null
  memory_generation_id: string | null
  ai_index: number | null
  pinned_at: number | null
  edited_at: number | null
  deleted_at: number | null
  deleted_by: string | null
  branch_key: string | null
  replaced_at: number | null
  created_at: number
  updated_at: number
  updated_by_device: string | null
}

export function mapMessage(row: MessageRow): Message {
  let meta: MessageMeta | null = null
  if (row.meta) {
    try {
      meta = JSON.parse(row.meta) as MessageMeta
    } catch {
      meta = null
    }
  }
  return {
    id: row.id,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    senderType: row.sender_type as SenderType,
    type: row.type as MessageType,
    content: row.content,
    meta,
    replyToId: row.reply_to_id,
    seq: row.seq,
    clientNonce: row.client_nonce,
    aiGenerationId: row.ai_generation_id,
    aiIndex: row.ai_index,
    pinnedAt: row.pinned_at,
    editedAt: row.edited_at,
    deletedAt: row.deleted_at,
    deletedBy: row.deleted_by,
    branchKey: row.branch_key,
    replacedAt: row.replaced_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    updatedByDevice: row.updated_by_device,
  }
}

export function findById(db: Executor, id: string): Promise<MessageRow | undefined> {
  return one<MessageRow>(db, 'SELECT * FROM messages WHERE id = ?', [id])
}

/** 个人删除后，不再从引用或重生成等旁路读取原消息。 */
export function findVisibleById(db: Executor, id: string, userId: string): Promise<MessageRow | undefined> {
  return one<MessageRow>(db, `SELECT * FROM messages WHERE id = ?
    AND NOT EXISTS (SELECT 1 FROM message_user_deletions d WHERE d.message_id = messages.id AND d.user_id = ?)`, [id, userId])
}

/** 批量按 id 加载（转发用），返回顺序不作保证，调用方按需排序 */
export async function findByIds(db: Executor, ids: string[]): Promise<MessageRow[]> {
  if (ids.length === 0) return []
  const placeholders = ids.map(() => '?').join(', ')
  return all<MessageRow>(db, `SELECT * FROM messages WHERE id IN (${placeholders})`, ids)
}

/** 引用回复时展示的摘要：非文本消息收敛成占位词，撤回后统一提示 */
export function previewOf(row: MessageRow, max = 80): string {
  if (row.deleted_at) return '消息已撤回'
  switch (row.type) {
    case 'image':
      return '[图片]'
    case 'file':
      return '[文件]'
    case 'sticker':
      return '[表情]'
    case 'voice':
      return '[语音]'
    default:
      return momentSharePreview(row.content, max) ?? row.content.trim().slice(0, max)
  }
}

/** 幂等发送：同一发送者的同一 nonce 只落一条 */
export function findByNonce(db: Executor, senderId: string, clientNonce: string): Promise<MessageRow | undefined> {
  return one<MessageRow>(db, 'SELECT * FROM messages WHERE sender_id = ? AND client_nonce = ?', [
    senderId,
    clientNonce,
  ])
}

/** 会话维度查 nonce：AI 消息（sender_id 为 NULL）与系统消息用它做幂等 */
export function findByNonceInConversation(
  db: Executor,
  conversationId: string,
  clientNonce: string,
): Promise<MessageRow | undefined> {
  return one<MessageRow>(
    db,
    'SELECT * FROM messages WHERE conversation_id = ? AND client_nonce = ? LIMIT 1',
    [conversationId, clientNonce],
  )
}

export interface InsertMessageInput {
  conversationId: string
  senderId?: string | null
  senderType?: SenderType
  type: MessageType
  content: string
  meta?: MessageMeta | null
  replyToId?: string | null
  seq: number
  clientNonce?: string | null
  aiGenerationId?: string | null
  memoryGenerationId?: string | null
  aiIndex?: number | null
  createdAt: number
  updatedByDevice?: string | null
}

export async function insert(db: Executor, input: InsertMessageInput): Promise<MessageRow> {
  const id = ulid()
  // RETURNING 一次拿到落库后的完整行，省去额外的回读查询
  const row = await one<MessageRow>(
    db,
    `INSERT INTO messages
       (id, conversation_id, sender_id, sender_type, type, content, meta, reply_to_id,
        seq, client_nonce, ai_generation_id, memory_generation_id, ai_index, pinned_at, edited_at, deleted_at, deleted_by,
        created_at, updated_at, updated_by_device)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?)
     RETURNING *`,
    [
      id,
      input.conversationId,
      input.senderId ?? null,
      input.senderType ?? 'user',
      input.type,
      input.content,
      input.meta ? JSON.stringify(input.meta) : null,
      input.replyToId ?? null,
      input.seq,
      input.clientNonce ?? null,
      input.aiGenerationId ?? null,
      input.memoryGenerationId ?? null,
      input.aiIndex ?? null,
      input.createdAt,
      input.createdAt,
      input.updatedByDevice ?? null,
    ],
  )
  if (!row) throw new Error('插入消息后回读失败')
  return row
}

/** 提及写穿：@ 到谁就写一行，会话列表的 mention_count 从 message_mentions 计数 */
export async function insertMentions(db: Executor, row: MessageRow, mentionUserIds: string[]): Promise<void> {
  for (const userId of mentionUserIds) {
    await run(
      db,
      'INSERT INTO message_mentions (conversation_id, message_id, user_id, seq) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING',
      [row.conversation_id, row.id, userId, row.seq],
    )
  }
}

export interface PageQuery {
  conversationId: string
  before?: number | null
  after?: number | null
  limit: number
  visibleToUserId?: string
}

/** 双向分页：before 向前翻历史，after 用于补洞 */
export async function page(db: Executor, query: PageQuery): Promise<MessageRow[]> {
  const params: unknown[] = [query.conversationId]
  let where = 'conversation_id = ?'

  if (query.before != null) {
    where += ' AND seq < ?'
    params.push(query.before)
  }
  if (query.after != null) {
    where += ' AND seq > ?'
    params.push(query.after)
  }

  if (query.visibleToUserId) {
    where += ' AND NOT EXISTS (SELECT 1 FROM message_user_deletions d WHERE d.message_id = messages.id AND d.user_id = ?)'
    params.push(query.visibleToUserId)
  }

  // 被重生成替换掉的旧回复只有分支接口会读，聊天记录与提示词都不该看见
  where += ' AND replaced_at IS NULL'

  const order = query.after != null && query.before == null ? 'ASC' : 'DESC'
  params.push(query.limit)

  return all<MessageRow>(db, `SELECT * FROM messages WHERE ${where} ORDER BY seq ${order} LIMIT ?`, params)
}

/** 仅返回有图片或文件的未删除、未替换消息；按会话序号查更早一页。 */
export function pageAttachments(
  db: Executor,
  conversationId: string,
  userId: string,
  before: number | undefined,
  limit: number,
): Promise<Array<Pick<MessageRow, 'id' | 'created_at' | 'seq' | 'meta'>>> {
  const beforeFilter = before === undefined ? '' : ' AND m.seq < ?'
  return all<Pick<MessageRow, 'id' | 'created_at' | 'seq' | 'meta'>>(
    db,
    `SELECT m.id, m.created_at, m.seq, m.meta FROM messages m
       JOIN conversations c ON c.id = m.conversation_id AND c.deleted_at IS NULL
       JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ? AND cm.left_at IS NULL
       WHERE m.conversation_id = ? AND m.deleted_at IS NULL AND m.replaced_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM message_user_deletions d WHERE d.message_id = m.id AND d.user_id = cm.user_id)
         AND EXISTS (
           SELECT 1 FROM jsonb_array_elements(
             CASE WHEN m.meta IS JSON OBJECT THEN
               CASE WHEN jsonb_typeof(m.meta::jsonb -> 'attachments') = 'array'
                    THEN m.meta::jsonb -> 'attachments' ELSE '[]'::jsonb END
             ELSE '[]'::jsonb END
           ) AS a(item)
           WHERE a.item->>'kind' IN ('image', 'file')
         )${beforeFilter}
       ORDER BY m.seq DESC LIMIT ?`,
    before === undefined ? [userId, conversationId, limit] : [userId, conversationId, before, limit],
  )
}

export async function updateContent(
  db: Executor,
  id: string,
  content: string,
  editedAt: number,
  deviceId?: string | null,
): Promise<MessageRow> {
  const row = await one<MessageRow>(
    db,
    'UPDATE messages SET content = ?, edited_at = ?, updated_at = ?, updated_by_device = ? WHERE id = ? RETURNING *',
    [content, editedAt, editedAt, deviceId ?? null, id],
  )
  if (!row) throw new Error('更新消息后回读失败')
  return row
}

/** 撤回是写墓碑，不是物理删除，客户端才能同步到「已撤回」状态 */
export async function softDelete(db: Executor, id: string, deletedBy: string, at: number): Promise<MessageRow> {
  const row = await one<MessageRow>(
    db,
    'UPDATE messages SET deleted_at = ?, deleted_by = ?, content = ?, updated_at = ? WHERE id = ? RETURNING *',
    [at, deletedBy, '', at, id],
  )
  if (!row) throw new Error('撤回消息后回读失败')
  return row
}

/** 一次生成落下的全部消息，按分段顺序 */
export function listByGeneration(
  db: Executor,
  conversationId: string,
  generationId: string,
): Promise<MessageRow[]> {
  return all<MessageRow>(
    db,
    `SELECT * FROM messages WHERE conversation_id = ? AND ai_generation_id = ? AND deleted_at IS NULL
       ORDER BY seq ASC`,
    [conversationId, generationId],
  )
}

/** 槽位 key：首条回复用自身 id，重生成出来的回复继承同一条 */
export function branchKeyOf(row: MessageRow): string {
  return row.branch_key ?? row.id
}

/** 同一槽位的全部候选回复，按写入顺序排；含被替换掉的旧版本 */
export function listBranches(db: Executor, branchKey: string): Promise<MessageRow[]> {
  return all<MessageRow>(
    db,
    'SELECT * FROM messages WHERE (branch_key = ? OR id = ?) AND deleted_at IS NULL ORDER BY seq ASC',
    [branchKey, branchKey],
  )
}

/** 标记旧回复被替换：只写时间戳，正文留着供分支切换回看 */
export async function markReplaced(
  db: Executor,
  ids: string[],
  branchKey: string,
  replacedAt: number | null,
): Promise<MessageRow[]> {
  if (ids.length === 0) return []
  const placeholders = ids.map(() => '?').join(', ')
  return all<MessageRow>(
    db,
    `UPDATE messages SET branch_key = ?, replaced_at = ?, updated_at = ? WHERE id IN (${placeholders}) RETURNING *`,
    [branchKey, replacedAt, Date.now(), ...ids],
  )
}

/** 一轮生成落下的分段统一挂到槽位上（生成前拿不到 id，只能事后补） */
export async function attachBranch(
  db: Executor,
  generationId: string,
  branchKey: string,
): Promise<void> {
  await run(
    db,
    'UPDATE messages SET branch_key = ?, updated_at = ? WHERE ai_generation_id = ?',
    [branchKey, Date.now(), generationId],
  )
}

export async function setPinned(db: Executor, id: string, pinnedAt: number | null): Promise<MessageRow> {
  const row = await one<MessageRow>(
    db,
    'UPDATE messages SET pinned_at = ?, updated_at = ? WHERE id = ? RETURNING *',
    [pinnedAt, Date.now(), id],
  )
  if (!row) throw new Error('置顶消息后回读失败')
  return row
}

export function listPinned(db: Executor, conversationId: string, userId: string): Promise<MessageRow[]> {
  return all<MessageRow>(
    db,
    `SELECT * FROM messages
       WHERE conversation_id = ? AND pinned_at IS NOT NULL AND deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM message_user_deletions d WHERE d.message_id = messages.id AND d.user_id = ?)
       ORDER BY pinned_at DESC`,
    [conversationId, userId],
  )
}

export async function lastSeq(db: Executor, conversationId: string): Promise<number> {
  const row = await one<{ s: number }>(
    db,
    'SELECT COALESCE(MAX(seq), 0) AS s FROM messages WHERE conversation_id = ?',
    [conversationId],
  )
  return row?.s ?? 0
}
