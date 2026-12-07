import { useAiStore } from '@/stores/ai'
import { useContactsStore } from '@/stores/contacts'
import { useConversationsStore } from '@/stores/conversations'
import { useMessagesStore } from '@/stores/messages'
import { useSystemNotificationsStore } from '@/stores/system-notifications'
import { useSyncStore } from '@/stores/sync'
import { initFileCache } from '@/platform/file-cache'

/** 启动时预载消息的会话数上限：只保最近一屏，避免冷启动把全部历史都拉一遍 */
const PRELOAD_RECENT = 10

/**
 * 本地镜像就绪：会话列表与最近消息全部读本地 SQLite，不需要任何网络。
 * 离线态、断网冷启动都靠这一步出首屏。
 */
export async function hydrateLocalWorkspace(): Promise<void> {
  // 附件缓存索引先就绪，消息列表渲染时才能优先命中本地 blob
  void initFileCache()
  await useConversationsStore().hydrate()
  // 挂好系统通知点击回调并同步当前权限；通知本身由 message.created 直接触发
  void useSystemNotificationsStore().init()
}

/**
 * 联网增强：拉最新会话列表、预载最近一屏消息、接上实时通道。
 * 所有请求都自行吞掉失败——离线时它只是空转，恢复登录后由调用方重跑一遍。
 */
export function syncFromServer(): void {
  const conversations = useConversationsStore()
  void conversations
    .refresh()
    .catch(() => undefined)
    // 只预载最近一屏会话的消息，剩下的点开时再按需拉取
    .then(() =>
      useMessagesStore().preload(
        conversations.ordered.slice(0, PRELOAD_RECENT).map((c) => c.id),
      ),
    )
  // 角色列表供通讯录与 AI 分区使用，离线时读本地镜像
  void useAiStore().load().catch(() => undefined)
  // 好友关系决定私聊标题是否带临时标记，启动即拉取
  void useContactsStore().load().catch(() => undefined)
  void useSyncStore()
    .connect()
    .catch((e) => {
      console.warn('[workspace] 实时连接失败，稍后自动重试', e)
    })
}
