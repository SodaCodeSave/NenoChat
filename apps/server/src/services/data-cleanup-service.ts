import { all, type DB } from '../db'
import { withTx } from '../db/tx'
import * as conversationsRepo from '../db/repo/conversations'
import * as memoryRepo from '../db/repo/memory'
import * as messagesRepo from '../db/repo/messages'
import { now } from '../util/clock'
import { writeChange } from './change-log'

/**
 * 清空服务端聊天记录：AI 会话连会话本体一起删除，其它会话只清本人发出的消息。
 * AI 记忆一并失效，避免模型继续拿旧对话当事实。
 */
export async function deleteAllChatHistory(db: DB, userId: string): Promise<void> {
  await withTx(db, async (tx) => {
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
    await memoryRepo.forgetAll(tx, userId, now())
  })
}
