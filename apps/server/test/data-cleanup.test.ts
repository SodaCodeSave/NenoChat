import { ensureTestDatabase, testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { all, closeDb, initDb, one, run, type DB } from '../src/db'
import * as memoryRepo from '../src/db/repo/memory'
import * as dataCleanup from '../src/services/data-cleanup-service'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-data-cleanup-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let db: DB

async function createUser(id: string): Promise<void> {
  await run(
    db,
    `INSERT INTO users (id, username, display_name, password_hash, status, created_at, updated_at)
     VALUES (?, ?, ?, 'x', 'active', ?, ?)`,
    [id, id, id, Date.now(), Date.now()],
  )
}

async function seed(ownerId: string, conversationId: string): Promise<void> {
  const ts = Date.now()
  await createUser(ownerId)
  await run(
    db,
    `INSERT INTO conversations (id, type, name, ai_owner_user_id, created_at, updated_at)
     VALUES (?, 'ai', ?, ?, ?, ?)`,
    [conversationId, '测试会话', ownerId, ts, ts],
  )
  await memoryRepo.insertItem(db, {
    ownerId,
    scope: 'global',
    scopeId: ownerId,
    personaId: null,
    kind: 'profile',
    content: '用户喜欢喝美式咖啡',
    importance: 0.8,
    confidence: 0.7,
  })
  await memoryRepo.insertSummary(db, {
    conversationId,
    fromSeq: 1,
    toSeq: 5,
    summary: '上次聊了咖啡',
    tokenEstimate: 10,
    kind: 'rolling',
  })
  await run(
    db,
    `INSERT INTO messages (id, conversation_id, sender_type, type, content, seq, created_at, updated_at)
     VALUES (?, ?, 'ai', 'text', '好的', 1, ?, ?)`,
    [`msg-${conversationId}`, conversationId, ts, ts],
  )
}

beforeAll(async () => {
  await ensureTestDatabase(import.meta.url)
  db = await initDb()
})

afterAll(async () => {
  await closeDb()
  rmSync(dataDir, { recursive: true, force: true })
})

describe('清空 AI 记忆', () => {
  it('条目与摘要都写失效墓碑，物理行仍然保留', async () => {
    const ownerId = 'forget-owner-1'
    const conversationId = 'forget-conv-1'
    await seed(ownerId, conversationId)

    await dataCleanup.deleteAllMemories(db, ownerId)

    const items = await all<{ status: string; valid_to: number | null }>(
      db,
      'SELECT status, valid_to FROM ai_memory_items WHERE owner_id = ?',
      [ownerId],
    )
    expect(items).toHaveLength(1)
    expect(items[0].status).toBe('rejected')
    expect(items[0].valid_to).not.toBeNull()

    const summary = await one<{ valid_to: number | null }>(
      db,
      'SELECT valid_to FROM ai_memory_summaries WHERE conversation_id = ?',
      [conversationId],
    )
    expect(summary?.valid_to).not.toBeNull()
    expect(await memoryRepo.listSummaryHeads(db, conversationId)).toHaveLength(0)
    expect(await memoryRepo.lastCompactedSeq(db, conversationId)).toBe(0)
  })

  it('不清聊天记录', async () => {
    const ownerId = 'forget-owner-2'
    const conversationId = 'forget-conv-2'
    await seed(ownerId, conversationId)

    await dataCleanup.deleteAllMemories(db, ownerId)

    const messages = await all<{ id: string }>(db, 'SELECT id FROM messages WHERE conversation_id = ?', [conversationId])
    expect(messages).toHaveLength(1)
  })
})

describe('清空聊天记录', () => {
  it('AI 会话整体删除，消息与记忆都不再可读', async () => {
    const ownerId = 'chat-owner-1'
    const conversationId = 'chat-conv-1'
    await seed(ownerId, conversationId)

    await dataCleanup.deleteAllChatHistory(db, ownerId)

    const conversation = await one<{ id: string }>(db, 'SELECT id FROM conversations WHERE id = ?', [conversationId])
    expect(conversation).toBeUndefined()
    const messages = await all<{ id: string }>(db, 'SELECT id FROM messages WHERE conversation_id = ?', [conversationId])
    expect(messages).toHaveLength(0)

    const items = await all<{ id: string }>(
      db,
      "SELECT id FROM ai_memory_items WHERE owner_id = ? AND status = 'active' AND valid_to IS NULL",
      [ownerId],
    )
    expect(items).toHaveLength(0)
  })

  it('别人的会话不受影响', async () => {
    const ownerId = 'chat-owner-2'
    const otherId = 'chat-owner-3'
    await seed(ownerId, 'chat-conv-2')
    await seed(otherId, 'chat-conv-3')

    await dataCleanup.deleteAllChatHistory(db, ownerId)

    const other = await one<{ id: string }>(db, 'SELECT id FROM conversations WHERE id = ?', ['chat-conv-3'])
    expect(other?.id).toBe('chat-conv-3')
  })
})

describe('单会话清理', () => {
  async function seedScoped(ownerId: string, conversationId: string): Promise<void> {
    await seed(ownerId, conversationId)
    await memoryRepo.insertItem(db, {
      ownerId,
      scope: 'conversation',
      scopeId: conversationId,
      personaId: null,
      kind: 'event',
      content: '这条只属于当前会话',
      importance: 0.6,
      confidence: 0.7,
      sourceConversationId: conversationId,
    })
  }

  it('清聊天记录时保留会话本体，只失效会话作用域的记忆', async () => {
    const ownerId = 'single-owner-1'
    const conversationId = 'single-conv-1'
    await seedScoped(ownerId, conversationId)

    await dataCleanup.deleteConversationChatHistory(db, ownerId, conversationId)

    const conversation = await one<{ id: string }>(db, 'SELECT id FROM conversations WHERE id = ?', [conversationId])
    expect(conversation?.id).toBe(conversationId)
    const messages = await all<{ deleted_at: number | null }>(
      db,
      'SELECT deleted_at FROM messages WHERE conversation_id = ?',
      [conversationId],
    )
    expect(messages).toHaveLength(1)
    expect(messages[0].deleted_at).not.toBeNull()

    const globalItem = await one<{ status: string }>(
      db,
      "SELECT status FROM ai_memory_items WHERE owner_id = ? AND scope = 'global'",
      [ownerId],
    )
    expect(globalItem?.status).toBe('active')
    const scopedItem = await one<{ status: string }>(
      db,
      "SELECT status FROM ai_memory_items WHERE owner_id = ? AND scope = 'conversation'",
      [ownerId],
    )
    expect(scopedItem?.status).toBe('rejected')
  })

  it('只清记忆时聊天记录保留', async () => {
    const ownerId = 'single-owner-2'
    const conversationId = 'single-conv-2'
    await seedScoped(ownerId, conversationId)

    await dataCleanup.deleteConversationMemories(db, ownerId, conversationId)

    const messages = await all<{ deleted_at: number | null }>(
      db,
      'SELECT deleted_at FROM messages WHERE conversation_id = ?',
      [conversationId],
    )
    expect(messages).toHaveLength(1)
    expect(messages[0].deleted_at).toBeNull()
    expect(await memoryRepo.listSummaryHeads(db, conversationId)).toHaveLength(0)
  })

  it('不能操作别人的 AI 会话', async () => {
    await seed('single-owner-3', 'single-conv-3')
    await expect(
      dataCleanup.deleteConversationMemories(db, 'someone-else', 'single-conv-3'),
    ).rejects.toThrow('AI 会话不存在')
  })
})
