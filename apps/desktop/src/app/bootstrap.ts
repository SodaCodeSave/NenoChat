import { useAuthStore } from '@/stores/auth'
import { useAgentStore } from '@/stores/agent'
import { useAiStore } from '@/stores/ai'
import { useContactsStore } from '@/stores/contacts'
import { useConversationsStore } from '@/stores/conversations'
import { useMembersStore } from '@/stores/members'
import { useMessagesStore } from '@/stores/messages'
import { useRecoveryStore } from '@/stores/recovery'
import { useSystemNotificationsStore } from '@/stores/system-notifications'
import { useServersStore } from '@/stores/servers'
import { useSyncStore } from '@/stores/sync'
import { useVoiceStore } from '@/stores/voice'
import { hasLocalDb } from '@/platform/db'
import { onAppForegroundChange } from '@/platform/system-notification'
import { hydrateLocalWorkspace, syncFromServer } from './workspace'

export type BootstrapStage = 'starting' | 'server' | 'auth' | 'cache' | 'realtime' | 'ready' | 'error'

/** 前后台监听只需挂一次，重复 bootstrap 不要重复订阅 */
let foregroundBound = false

/**
 * 启动顺序：服务器 → 登录态 → 本地镜像 → 实时连接。
 * 首屏始终先读本地 SQLite，网络只做增强，断网也能看到历史。
 * 登录态恢复不了但本地有镜像时进离线态：返回 true 让界面照常进主界面只读。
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
    await hydrateLocalWorkspace()
    // 离线态只读本地镜像；恢复登录由 recovery 负责，成功后自己重跑联网增强
    useRecoveryStore().init()
    if (auth.isOffline) {
      onStage('ready')
      return true
    }

    onStage('realtime')
    syncFromServer()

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
  // 语音设置也跟着服务器走，切服后不能沿用上一个账号的密钥掩码
  useVoiceStore().reset()
  // 通知条属于上一个账号的内容，退出时就地清掉
  useSystemNotificationsStore().clearAll()
  useSyncStore().disconnect()
  useSyncStore().reset()
  if (!hasLocalDb()) {
    // 浏览器模式没有本地库，切换服务器后需要重新拉取
    void useConversationsStore().refresh().catch(() => undefined)
  }
}
