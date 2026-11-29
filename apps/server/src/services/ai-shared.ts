import type { DB } from '../db'
import * as conversationsRepo from '../db/repo/conversations'
import * as memoryService from './memory-service'

/**
 * 各调度器共用的小工具：把记忆拼成提示词里的「你记得的事」。
 * 主动私聊与角色动态共用同一份格式，改这里两边一起变。
 */
export async function buildMemoryDigest(db: DB, conversationId: string): Promise<string> {
  const conv = await conversationsRepo.findById(db, conversationId)
  if (!conv?.ai_owner_user_id) return ''
  return memoryService.buildMemoryDigest(db, {
    ownerId: conv.ai_owner_user_id,
    personaId: conv.ai_persona_id,
    conversationId,
  })
}
