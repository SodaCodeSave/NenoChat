/**
 * 上次打开的会话：冷启动时优先落回会话页，而不是每次都停在欢迎页。
 * 按服务器隔离保存，切换服务器不会把上一个服务器的会话 id 带过来。
 */

const KEY_PREFIX = 'nenochat.lastConversation'

function keyOf(serverId: string): string {
  return `${KEY_PREFIX}.${serverId}`
}

/** 预览/测试等无浏览器环境直接跳过，读不到就按「没有记录」处理 */
function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function rememberLastConversation(serverId: string, conversationId: string): void {
  if (!serverId || !conversationId) return
  try {
    storage()?.setItem(keyOf(serverId), conversationId)
  } catch {
    // 隐私模式下写入会抛异常，记不住不影响本次浏览
  }
}

export function lastConversationOf(serverId: string): string | null {
  if (!serverId) return null
  try {
    return storage()?.getItem(keyOf(serverId)) ?? null
  } catch {
    return null
  }
}

export function forgetLastConversation(serverId: string): void {
  if (!serverId) return
  try {
    storage()?.removeItem(keyOf(serverId))
  } catch {
    // 同上，清不掉只是下次多试一次
  }
}
