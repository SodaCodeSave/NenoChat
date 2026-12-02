import { useAuthStore } from '@/stores/auth'
import { useAgentStore } from '@/stores/agent'
import { useAiStore } from '@/stores/ai'
import { useContactsStore } from '@/stores/contacts'
import { useConversationsStore } from '@/stores/conversations'
import { useMembersStore } from '@/stores/members'
import { useMessagesStore } from '@/stores/messages'
import { useSystemNotificationsStore } from '@/stores/system-notifications'
import { useServersStore } from '@/stores/servers'
import { useSyncStore } from '@/stores/sync'
import { hasLocalDb } from '@/platform/db'
import { initFileCache } from '@/platform/file-cache'
import { onAppForegroundChange } from '@/platform/system-notification'

export type BootstrapStage = 'starting' | 'server' | 'auth' | 'cache' | 'realtime' | 'ready' | 'error'

/** 启动时预载消息的会话数上限：只保最近一屏，避免冷启动把全部历史都拉一遍 */
const PRELOAD_RECENT = 10

/** 前后台监听只需挂一次，重复 bootstrap 不要重复订阅 */
let foregroundBound = false

/**
 * 启动顺序：服务器 → 登录态 → 本地镜像 → 实时连接。
 * 首屏始终先读本地 SQLite，网络只做增强，断网也能看到历史。
 */
export async function bootstrap(
  onStage: (stage: BootstrapStage, detail?: string) => void = () => {},
): Promise<boolean> {
  try {
    onStage('server')
    const servers = useServersStore()
    await servers.hydrate()

    if (!servers.current) {
      onStage('ready')
      return false
    }

    onStage('auth')
    const auth = useAuthStore()
    auth.bindServer()
    const restored = await auth.bootstrap()
    if (!restored) {
      onStage('ready')
      return false
    }

    onStage('cache')
    // 附件缓存索引先就绪，消息列表渲染时才能优先命中本地 blob
    void initFileCache()
    const conversations = useConversationsStore()
    await conversations.hydrate()
    // 本地镜像先出，再后台刷新，保证列表不会空屏
    void conversations.refresh()
      .catch(() => undefined)
      // 只预载最近一屏会话的消息，剩下的点开时再按需拉取
      .then(() => useMessagesStore().preload(conversations.ordered.slice(0, PRELOAD_RECENT).map((c) => c.id)))
    // 角色列表供通讯录与 AI 分区使用，离线时读本地镜像
    void useAiStore().load().catch(() => undefined)
    // 好友关系决定私聊标题是否带临时标记，启动即拉取
    void useContactsStore().load().catch(() => undefined)

    // 挂好系统通知点击回调并同步当前权限；通知本身由 message.created 直接触发
    void useSystemNotificationsStore().init()

    onStage('realtime')
    const sync = useSyncStore()
    sync.connect().catch((e) => {
      console.warn('[bootstrap] 实时连接失败，稍后自动重试', e)
    })

    // 手机退到后台后连接会被系统掐断，回到前台立刻补连而不是等退避定时器
    if (!foregroundBound) {
      foregroundBound = true
      onAppForegroundChange((foreground) => {
        if (foreground) useSyncStore().resume()
      })
    }

    onStage('ready')
    return true
  } catch (e) {
    onStage('error', e instanceof Error ? e.message : '启动失败')
    return false
  }
}

/** 切换服务器或退出登录时清空所有内存态，避免两个服务器的数据串台 */
export function resetWorkspace(): void {
  useConversationsStore().reset()
  useMessagesStore().reset()
  useMembersStore().reset()
  useContactsStore().reset()
  // 角色、服务商与互动设置都跟着服务器走，不清理会在新服务器上显示旧服务器的角色
  useAiStore().reset()
  // 助手会话与配置进度同样按服务器隔离
  useAgentStore().reset()
  // 通知条属于上一个账号的内容，退出时就地清掉
  useSystemNotificationsStore().clearAll()
  useSyncStore().disconnect()
  useSyncStore().reset()
  if (!hasLocalDb()) {
    // 浏览器模式没有本地库，切换服务器后需要重新拉取
    void useConversationsStore().refresh().catch(() => undefined)
  }
}
