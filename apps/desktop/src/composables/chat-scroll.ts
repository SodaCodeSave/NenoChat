import type { Message } from '@nenochat/shared'

/**
 * 新增的一批消息里是否包含他人消息。
 * 自己发的消息不用等滚动动画，直接落到最新位置。
 */
export function hasIncomingMessage(
  messages: Message[],
  from: number,
  currentUserId?: string,
): boolean {
  for (let index = Math.max(0, from); index < messages.length; index += 1) {
    const message = messages[index]
    if (message && message.senderId !== currentUserId) return true
  }
  return false
}
