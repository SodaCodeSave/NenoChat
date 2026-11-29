import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { Message, NotificationLevel } from '@nenochat/shared'
import {
  messageNotificationKind,
  notificationPreview,
  shouldShowSystemNotification,
  systemNotificationBody,
} from '@nenochat/shared/notifications/rules'
import { router } from '@/app/router'
import {
  clearAllNotifications,
  clearConversationNotification,
  consumePendingNotificationClick,
  getKeepAliveStatus,
  getNotificationPermission,
  installAppStateBridge,
  isAppForeground,
  isAppWindowFocused,
  onAppForegroundChange,
  onSystemNotificationClick,
  playNotificationSound,
  requestIgnoreBatteryOptimizations,
  requestNotificationPermission,
  sendSystemNotification,
  startKeepAlive,
  stopKeepAlive,
  type KeepAliveStatus,
  type SystemNotificationPermission,
} from '@/platform/system-notification'
import { useAuthStore } from './auth'
import { useConversationsStore } from './conversations'

const SENT_CACHE_LIMIT = 300

/** 后台保活开关存在本地：它描述的是这台设备的行为，不该跟着账号同步 */
const KEEP_ALIVE_KEY = 'nenochat.keepAlive'

/** 系统通知权限只在装机后主动申请一次，用户拒绝后就不再打扰 */
const PERMISSION_ASKED_KEY = 'nenochat.notifyPermissionAsked'

function levelOf(value?: string | null): NotificationLevel | null {
  return value === 'all' || value === 'mentions' || value === 'none'
    ? (value as NotificationLevel)
    : null
}

function readKeepAlivePreference(): boolean {
  try {
    return localStorage.getItem(KEEP_ALIVE_KEY) === '1'
  } catch {
    return false
  }
}

function writeKeepAlivePreference(enabled: boolean): void {
  try {
    localStorage.setItem(KEEP_ALIVE_KEY, enabled ? '1' : '0')
  } catch {
    /* 隐私模式下写不进去，本次会话内仍然生效 */
  }
}

function permissionAsked(): boolean {
  try {
    return localStorage.getItem(PERMISSION_ASKED_KEY) === '1'
  } catch {
    return false
  }
}

function markPermissionAsked(): void {
  try {
    localStorage.setItem(PERMISSION_ASKED_KEY, '1')
  } catch {
    /* 同上 */
  }
}

/**
 * 系统通知：直接消费 message.created，按设置与免打扰决定是否弹窗。
 * 不保存通知历史，主页的未读状态就是唯一的消息入口。
 */
export const useSystemNotificationsStore = defineStore('systemNotifications', () => {
  const permission = ref<SystemNotificationPermission>('default')
  const keepAlive = ref<KeepAliveStatus>({
    supported: false,
    running: false,
    ignoringBatteryOptimizations: true,
  })
  /** 用户希望后台保活，实际是否跑起来取 keepAlive.running */
  const keepAlivePreferred = ref(false)

  let clickBound = false
  let foregroundBound = false
  const sentMessages = new Set<string>()

  function remember(messageId: string): void {
    sentMessages.add(messageId)
    if (sentMessages.size <= SENT_CACHE_LIMIT) return
    const oldest = sentMessages.values().next().value
    if (oldest) sentMessages.delete(oldest)
  }

  function openConversation(conversationId: string): void {
    void router.push(`/c/${conversationId}`)
  }

  function bindClicks(): void {
    if (clickBound) return
    clickBound = true
    onSystemNotificationClick(({ conversationId }) => {
      if (conversationId) openConversation(conversationId)
    })
  }

  /** 手机端保活服务需要跟着前台上车：后台启动前台服务会被系统拒绝 */
  function bindForeground(): void {
    if (foregroundBound) return
    foregroundBound = true
    onAppForegroundChange((foreground) => {
      if (!foreground) return
      // 系统回收过服务时，回到前台重新拉起
      if (keepAlivePreferred.value && !keepAlive.value.running) void enableKeepAlive(true)
      void refreshKeepAlive()
    })
  }

  async function refreshKeepAlive(): Promise<void> {
    keepAlive.value = await getKeepAliveStatus()
  }

  /** 启动时注册一次点击回调，并读取当前系统权限与保活状态 */
  async function init(): Promise<void> {
    installAppStateBridge()
    bindClicks()
    bindForeground()
    permission.value = await getNotificationPermission()

    // 冷启动时通知带来的会话 id 由这里取走，晚一步就丢了
    const pending = consumePendingNotificationClick()
    if (pending) openConversation(pending)

    keepAlivePreferred.value = readKeepAlivePreference()
    await refreshKeepAlive()
    if (keepAlivePreferred.value && keepAlive.value.supported && !keepAlive.value.running) {
      await enableKeepAlive(true)
    }

    // 手机端装机后主动要一次通知权限；拒绝过的（或桌面端）不再打扰
    if (keepAlive.value.supported && permission.value === 'default' && !permissionAsked()) {
      markPermissionAsked()
      await requestPermission()
    }
  }

  async function requestPermission(): Promise<SystemNotificationPermission> {
    permission.value = await requestNotificationPermission()
    return permission.value
  }

  async function refreshPermission(): Promise<void> {
    permission.value = await getNotificationPermission()
  }

  /** 打开或关闭后台保活；silent=true 时不改用户偏好（系统回收后的自动重启） */
  async function enableKeepAlive(silent = false): Promise<boolean> {
    if (!keepAlive.value.supported) return false
    const started = startKeepAlive()
    if (!silent) {
      keepAlivePreferred.value = started
      writeKeepAlivePreference(started)
    }
    await refreshKeepAlive()
    return started
  }

  async function disableKeepAlive(): Promise<void> {
    stopKeepAlive()
    keepAlivePreferred.value = false
    writeKeepAlivePreference(false)
    await refreshKeepAlive()
  }

  async function toggleKeepAlive(enabled: boolean): Promise<void> {
    if (enabled) await enableKeepAlive()
    else await disableKeepAlive()
  }

  function askIgnoreBatteryOptimizations(): void {
    requestIgnoreBatteryOptimizations()
  }

  /** 新消息到达：门控通过才调用系统通知 */
  async function onMessageCreated(message: Message): Promise<void> {
    const auth = useAuthStore()
    const settings = auth.notificationSettings
    if (!settings || !auth.user) return
    if (message.deletedAt) return
    if (sentMessages.has(message.id)) return

    const conversations = useConversationsStore()
    const conversation = conversations.byId.get(message.conversationId)
    const mentioned =
      message.meta?.mentionAll === true ||
      (message.meta?.mentions ?? []).includes(auth.user.id)

    const kind = messageNotificationKind({
      conversationType: conversation?.type ?? 'direct',
      senderType: message.senderType,
      senderId: message.senderId,
      selfId: auth.user.id,
      mentioned,
      proactive: message.meta?.ai?.proactive === true,
      aiIndex: message.aiIndex ?? message.meta?.ai?.index ?? null,
    })
    if (!kind) return

    const focused = await isAppWindowFocused()
    const allowed = shouldShowSystemNotification({
      kind,
      settings,
      conversationLevel: levelOf(conversation?.notificationLevel),
      mentioned,
      conversationVisible: conversations.activeId === message.conversationId,
      appFocused: focused,
    })
    if (!allowed) return

    remember(message.id)
    const preview = notificationPreview(message.type, message.content)
    const delivered = await sendSystemNotification({
      title: conversation?.name || conversation?.partnerName || '新消息',
      body: systemNotificationBody(settings.showPreview, preview),
      conversationId: message.conversationId,
      silent: !settings.soundEnabled,
      count: conversations.totalUnread,
    })
    // 手机端投递成功说明走的是系统通知，不需要再补提示音
    if (!delivered && settings.soundEnabled) playNotificationSound()
  }

  /** 进入会话读完消息后清掉它的通知条 */
  function dismiss(conversationId: string): void {
    clearConversationNotification(conversationId)
  }

  /** 退出登录或切换服务器时整批清空，别把上一个账号的消息留在通知栏 */
  function clearAll(): void {
    clearAllNotifications()
    sentMessages.clear()
  }

  /** 设置页的测试通知，用来确认系统授权与通知渠道是否放行 */
  async function sendTest(): Promise<boolean> {
    const settings = useAuthStore().notificationSettings
    return sendSystemNotification({
      title: 'NenoChat',
      body: systemNotificationBody(settings?.showPreview ?? true, '这是一条测试通知'),
      silent: !(settings?.soundEnabled ?? true),
    })
  }

  return {
    permission,
    keepAlive,
    keepAlivePreferred,
    init,
    requestPermission,
    refreshPermission,
    refreshKeepAlive,
    enableKeepAlive,
    disableKeepAlive,
    toggleKeepAlive,
    askIgnoreBatteryOptimizations,
    onMessageCreated,
    dismiss,
    clearAll,
    sendTest,
    isForeground: isAppForeground,
  }
})
