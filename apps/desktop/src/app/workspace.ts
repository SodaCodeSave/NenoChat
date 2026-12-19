import { useAiStore } from '@/stores/ai'
import { useContactsStore } from '@/stores/contacts'
import { useConversationsStore } from '@/stores/conversations'
import { useSystemNotificationsStore } from '@/stores/system-notifications'
import { useSyncStore } from '@/stores/sync'
import { initFileCache } from '@/platform/file-cache'

/** 本地镜像就绪：会话列表先读 SQLite；具体会话打开后再读对应的最近消息。 */
export async function hydrateLocalWorkspace(): Promise<void> {
  // 附件缓存索引先就绪，消息列表渲染时才能优先命中本地 blob
  void initFileCache()
  await useConversationsStore().hydrate()
  // 挂好系统通知点击回调并同步当前权限；通知本身由 message.created 直接触发
  void useSystemNotificationsStore().init()
}

/**
 * 联网增强：刷新会话摘要并接上实时通道。历史只由实际打开的会话加载，
 * 避免启动或重连时读一批用户没点开的会话。
 */
export function syncFromServer(): void {
  void useConversationsStore().refresh().catch(() => undefined)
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
