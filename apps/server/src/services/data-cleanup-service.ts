import { ConversationType } from '@nenochat/shared'
import { all, one, type DB } from '../db'
import { withTx } from '../db/tx'
import { err } from '../util/errors'
import * as conversationsRepo from '../db/repo/conversations'
import * as memoryRepo from '../db/repo/memory'
import * as messagesRepo from '../db/repo/messages'
import { retirePrivateFactsForOwner } from '../im/private-facts'
import { now } from '../util/clock'
import { writeChange } from './change-log'

/**
 * 清空服务端聊天记录：AI 会话连会话本体一起删除，其它会话只清本人发出的消息。
 * AI 记忆一并失效，避免模型继续拿旧对话当事实。
 */
export async function deleteAllChatHistory(db: DB, userId: string): Promise<void> {
  await withTx(db, async (tx) => {
    await retirePrivateFactsForOwner(tx, userId)
    const at = now()
    const aiConversations = await all<{ id: string }>(
      tx,
      "SELECT id FROM conversations WHERE type = 'ai' AND ai_owner_user_id = ?",
      [userId],
    )
    for (const conversation of aiConversations) {
      await writeChange(tx, {
        entity: 'conversation',
        entityId: conversation.id,
        op: 'delete',
        conversationId: conversation.id,
        userId,
        actorId: userId,
        payload: { id: conversation.id },
      })
      await conversationsRepo.hardDelete(tx, conversation.id)
    }

    const ownMessages = await all<{ id: string; conversation_id: string }>(
      tx,
      `SELECT id, conversation_id FROM messages
        WHERE sender_id = ? AND deleted_at IS NULL
          AND conversation_id NOT IN (
            SELECT id FROM conversations WHERE type = 'ai' AND ai_owner_user_id = ?
          )`,
      [userId, userId],
    )
    for (const row of ownMessages) {
      const updated = await messagesRepo.softDelete(tx, row.id, userId, at)
      await writeChange(tx, {
        entity: 'message',
        entityId: row.id,
        op: 'upsert',
        conversationId: row.conversation_id,
        payload: messagesRepo.mapMessage(updated),
        actorId: userId,
      })
    }

    await memoryRepo.forgetAll(tx, userId, at)
  })
}

/** 只清空 AI 记忆，聊天记录保留 */
export async function deleteAllMemories(db: DB, userId: string): Promise<void> {
  await withTx(db, async (tx) => {
    await retirePrivateFactsForOwner(tx, userId)
    await memoryRepo.forgetAll(tx, userId, now())
  })
}

/** 单会话清理只允许操作本人的 AI 会话 */
async function assertOwnedAiConversation(db: DB, userId: string, conversationId: string): Promise<void> {
  const conversation = await one<{ type: string; ai_owner_user_id: string | null }>(
    db,
    'SELECT type, ai_owner_user_id FROM conversations WHERE id = ?',
    [conversationId],
  )
  if (!conversation || conversation.type !== ConversationType.Ai || conversation.ai_owner_user_id !== userId) {
    throw err.notFound('AI 会话不存在')
  }
}

/** 清空某个 AI 会话的聊天记录：会话保留，消息写墓碑并同步，会话记忆一并失效 */
export async function deleteConversationChatHistory(db: DB, userId: string, conversationId: string): Promise<void> {
  await withTx(db, async (tx) => {
    await assertOwnedAiConversation(tx, userId, conversationId)
    const at = now()
    const rows = await all<{ id: string }>(
      tx,
      'SELECT id FROM messages WHERE conversation_id = ? AND deleted_at IS NULL',
      [conversationId],
    )
    for (const row of rows) {
      const updated = await messagesRepo.softDelete(tx, row.id, userId, at)
      await writeChange(tx, {
        entity: 'message',
        entityId: row.id,
        op: 'upsert',
        conversationId,
        payload: messagesRepo.mapMessage(updated),
        actorId: userId,
      })
    }
    await memoryRepo.forgetConversation(tx, conversationId, at)
  })
}

/** 只清空某个 AI 会话作用域的记忆，聊天记录保留 */
export async function deleteConversationMemories(db: DB, userId: string, conversationId: string): Promise<void> {
  await withTx(db, async (tx) => {
    await assertOwnedAiConversation(tx, userId, conversationId)
    await memoryRepo.forgetConversation(tx, conversationId, now())
  })
}
