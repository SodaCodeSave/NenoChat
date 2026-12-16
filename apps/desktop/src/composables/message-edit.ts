import type { Message } from '@nenochat/shared'

/** 与服务端一致：本人文本，或本人 AI 会话/拥有的群聊角色发出的文本。 */
export function canEditMessage(message: Message, userId: string | undefined, isAiConversation: boolean, ownedPersonaIds: Set<string>): boolean {
  if (!userId || message.type !== 'text' || message.deletedAt || message.localStatus === 'pending' || message.localStatus === 'failed') return false
  if (message.senderId === userId) return true
  if (isAiConversation && (message.senderType === 'ai' || message.senderType === 'actor')) return true
  return message.senderType === 'ai' && !!message.meta?.ai?.personaId && ownedPersonaIds.has(message.meta.ai.personaId)
}
