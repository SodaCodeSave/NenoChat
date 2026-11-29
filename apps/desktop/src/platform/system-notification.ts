import { isTauri, platformName } from './device'

/** 系统通知能力：手机走原生通知桥，桌面 Tauri 走通知插件，浏览器开发环境退回 Notification API */

/** Android 原生通知桥，由 MainActivity 注入 */
interface NativeNotifyBridge {
  permissionStatus(): string
  permissionDeclared(): boolean
  requestPermission(): void
  post(payload: string): boolean
  cancelConversation(conversationId: string): void
  cancelAll(): void
  consumeClick(): string
  openSettings(): void
  startKeepAlive(): boolean
  stopKeepAlive(): void
  keepAliveStatus(): string
  requestIgnoreBatteryOptimizations(): void
}

interface NotifyWindow extends Window {
  NenoNotify?: NativeNotifyBridge
  __nenoNotifyWake?: () => void
  __nenoNotifyPermissionResult?: (state: string) => void
  __nenoAppState?: (state: string) => void
}

function notifyWindow(): NotifyWindow | null {
  return typeof window === 'undefined' ? null : (window as NotifyWindow)
}

/** 手机端原生桥只在 Android WebView 里存在，浏览器与桌面端拿不到 */
function androidBridge(): NativeNotifyBridge | null {
  const bridge = notifyWindow()?.NenoNotify
  return bridge && typeof bridge.post === 'function' ? bridge : null
}

function isAndroidNative(): boolean {
  return isTauri() && platformName() === 'android'
}

/** 是否具备原生通知能力（手机端由系统通知栏接管，桌面由通知插件接管） */
export function hasNativeNotificationBridge(): boolean {
  return androidBridge() !== null
}

/** Windows 走自建 AUMID 的原生命令，其余平台继续用通知插件 */
function isWindowsDesktop(): boolean {
  return isTauri() && platformName() === 'win32'
}

export type SystemNotificationPermission = 'granted' | 'denied' | 'default' | 'unsupported'

export interface SystemNotificationInput {
  title: string
  body: string
  conversationId?: string | null
  /** true 时不播放系统提示音 */
  silent?: boolean
  /** 应用总未读数，手机会用它显示通知栏角标数字 */
  count?: number
}

export interface SystemNotificationClickPayload {
  conversationId?: string | null
}

export interface KeepAliveStatus {
  /** 当前平台是否支持后台保活 */
  supported: boolean
  running: boolean
  /** 已加入电池优化白名单；未加入时 Doze 会挂起网络 */
  ignoringBatteryOptimizations: boolean
}

let clickHandler: ((payload: SystemNotificationClickPayload) => void) | null = null
let actionListenerReady = false

/** 前后台状态：手机端由 MainActivity 的 onResume/onPause 推送，其它平台默认在前台 */
let appForeground = true
const appStateListeners = new Set<(foreground: boolean) => void>()
let appStateInstalled = false

export function onSystemNotificationClick(
  handler: (payload: SystemNotificationClickPayload) => void,
): void {
  clickHandler = handler
  installAndroidClickBridge()
}

function dispatchClick(payload: SystemNotificationClickPayload): void {
  clickHandler?.(payload)
}

/** 注册一次全局回调：通知点击把它从原生层叫醒，再取走积压的会话 id */
function installAndroidClickBridge(): void {
  const target = notifyWindow()
  const bridge = androidBridge()
  if (!target || !bridge || target.__nenoNotifyWake) return
  target.__nenoNotifyWake = () => {
    const conversationId = bridge.consumeClick()
    if (conversationId) dispatchClick({ conversationId })
  }
}

/**
 * 取走启动前由通知带进来的会话 id。
 * 冷启动时原生层等不到 JS 就绪，只能把 id 存着让这里来取。
 */
export function consumePendingNotificationClick(): string | null {
  const bridge = androidBridge()
  if (!bridge) return null
  installAndroidClickBridge()
  const conversationId = bridge.consumeClick()
  return conversationId || null
}

export function installAppStateBridge(): void {
  if (appStateInstalled) return
  appStateInstalled = true
  const target = notifyWindow()
  if (!target || !isAndroidNative()) return
  target.__nenoAppState = (state: string) => {
    const foreground = state === 'foreground'
    if (foreground === appForeground) return
    appForeground = foreground
    for (const listener of appStateListeners) listener(foreground)
  }
}

/** 前后台切换订阅；回到前台时可以据此补连实时连接 */
export function onAppForegroundChange(listener: (foreground: boolean) => void): () => void {
  installAppStateBridge()
  appStateListeners.add(listener)
  return () => {
    appStateListeners.delete(listener)
  }
}

export function isAppForeground(): boolean {
  return appForeground
}

/** Tauri 的点击事件全局注册一次即可，extra 里带着会话 id */
async function ensureTauriActionListener(): Promise<void> {
  if (actionListenerReady || !isTauri()) return
  actionListenerReady = true
  try {
    if (isWindowsDesktop()) {
      const { listen } = await import('@tauri-apps/api/event')
      await listen<string>('system-notification://click', (event) => {
        dispatchClick({ conversationId: event.payload || null })
      })
      return
    }
    const { onAction } = await import('@tauri-apps/plugin-notification')
    await onAction((event) => {
      if (event.actionId !== 'tap') return
      const extra = event.notification?.extra ?? {}
      dispatchClick({
        conversationId: typeof extra.conversationId === 'string' ? extra.conversationId : null,
      })
    })
  } catch (e) {
    console.warn('[notification] 注册点击监听失败', e)
  }
}

function normalizePermission(state: string | null | undefined): SystemNotificationPermission {
  if (state === 'granted') return 'granted'
  if (state === 'denied') return 'denied'
  if (state === 'prompt' || state === 'default') return 'default'
  return 'unsupported'
}

export async function getNotificationPermission(): Promise<SystemNotificationPermission> {
  const bridge = androidBridge()
  if (bridge) {
    try {
      return normalizePermission(bridge.permissionStatus())
    } catch {
      return 'unsupported'
    }
  }
  if (isTauri()) {
    try {
      const { isPermissionGranted } = await import('@tauri-apps/plugin-notification')
      return (await isPermissionGranted()) ? 'granted' : 'default'
    } catch {
      return 'unsupported'
    }
  }
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported'
  return Notification.permission as SystemNotificationPermission
}

/** 主动申请权限；只有用户在设置里打开通知时才调用，避免启动即弹窗 */
export async function requestNotificationPermission(): Promise<SystemNotificationPermission> {
  const bridge = androidBridge()
  if (bridge) {
    const target = notifyWindow()
    if (!target) return 'unsupported'
    return new Promise<SystemNotificationPermission>((resolve) => {
      let settled = false
      const finish = (state: string): void => {
        if (settled) return
        settled = true
        delete target.__nenoNotifyPermissionResult
        window.clearTimeout(timer)
        resolve(normalizePermission(state))
      }
      // 系统弹窗的结果由 onRequestPermissionsResult 异步回传，这里等回调
      target.__nenoNotifyPermissionResult = finish
      const timer = window.setTimeout(() => finish(bridge.permissionStatus()), 60_000)
      try {
        bridge.requestPermission()
      } catch {
        finish('unsupported')
      }
    })
  }
  if (isTauri()) {
    try {
      const { isPermissionGranted, requestPermission } = await import('@tauri-apps/plugin-notification')
      if (await isPermissionGranted()) return 'granted'
      const result = await requestPermission()
      return result === 'granted' ? 'granted' : 'denied'
    } catch {
      return 'unsupported'
    }
  }
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported'
  try {
    const result = await Notification.requestPermission()
    return result === 'granted' ? 'granted' : result === 'denied' ? 'denied' : 'default'
  } catch {
    return 'unsupported'
  }
}

/** 权限被永久拒绝后只能去系统设置里手动打开 */
export function openNotificationSettings(): void {
  androidBridge()?.openSettings()
}

/**
 * 当前应用窗口是否在前台。
 * 不能用 document.hasFocus()：WebView2 在宿主窗口失焦后仍可能返回 true，
 * 会把后台消息误判成「正在看」而抑制系统通知。
 */
export async function isAppWindowFocused(): Promise<boolean> {
  if (isAndroidNative()) {
    // 手机端没有可靠的窗口焦点 API：退到后台的 WebView 里 isFocused 仍可能返回 true，
    // 只有 Activity 生命周期敢信
    installAppStateBridge()
    return appForeground
  }
  if (isTauri()) {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window')
      return await getCurrentWindow().isFocused()
    } catch {
      // 读不到状态时按「不在前台」处理，宁可多弹一次也不要漏通知
      return false
    }
  }
  return (
    typeof document !== 'undefined' &&
    document.visibilityState === 'visible' &&
    document.hasFocus()
  )
}

/** 调用系统通知；返回 false 表示当前环境无法展示 */
export async function sendSystemNotification(input: SystemNotificationInput): Promise<boolean> {
  const bridge = androidBridge()
  if (bridge) {
    try {
      installAndroidClickBridge()
      return bridge.post(
        JSON.stringify({
          title: input.title,
          body: input.body,
          conversationId: input.conversationId ?? '',
          silent: input.silent ?? false,
          count: input.count ?? 0,
        }),
      )
    } catch (e) {
      console.warn('[notification] 手机通知发送失败', e)
      return false
    }
  }

  if (isTauri()) {
    if (isWindowsDesktop()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core')
        await ensureTauriActionListener()
        await invoke('show_system_notification', {
          title: input.title,
          body: input.body,
          silent: input.silent ?? false,
          conversationId: input.conversationId ?? null,
        })
        return true
      } catch (e) {
        console.warn('[notification] 发送系统通知失败', e)
        return false
      }
    }
    try {
      const { isPermissionGranted, sendNotification } = await import('@tauri-apps/plugin-notification')
      if (!(await isPermissionGranted())) return false
      await ensureTauriActionListener()
      await sendNotification({
        title: input.title,
        body: input.body,
        silent: input.silent,
        extra: { conversationId: input.conversationId ?? '' },
      })
      return true
    } catch (e) {
      console.warn('[notification] 发送原生通知失败', e)
      return false
    }
  }

  if (typeof window === 'undefined' || !('Notification' in window)) return false
  if (Notification.permission !== 'granted') return false

  try {
    const notification = new Notification(input.title, {
      body: input.body,
      silent: input.silent,
    })
    notification.onclick = () => {
      window.focus()
      dispatchClick({ conversationId: input.conversationId ?? null })
      notification.close()
    }
    return true
  } catch (e) {
    console.warn('[notification] 浏览器通知发送失败', e)
    return false
  }
}

/** 读完某个会话后把它的通知条清掉，避免通知栏里留着已读消息 */
export function clearConversationNotification(conversationId: string): void {
  androidBridge()?.cancelConversation(conversationId)
}

export function clearAllNotifications(): void {
  androidBridge()?.cancelAll()
}

/** 后台保活能力只在手机端存在；桌面端本来就常驻，不需要额外服务 */
export async function getKeepAliveStatus(): Promise<KeepAliveStatus> {
  const bridge = androidBridge()
  if (!bridge) return { supported: false, running: false, ignoringBatteryOptimizations: true }
  try {
    const raw = JSON.parse(bridge.keepAliveStatus()) as Partial<KeepAliveStatus>
    return {
      supported: true,
      running: raw.running === true,
      ignoringBatteryOptimizations: raw.ignoringBatteryOptimizations === true,
    }
  } catch {
    return { supported: true, running: false, ignoringBatteryOptimizations: false }
  }
}

export function startKeepAlive(): boolean {
  try {
    return androidBridge()?.startKeepAlive() ?? false
  } catch {
    return false
  }
}

export function stopKeepAlive(): void {
  try {
    androidBridge()?.stopKeepAlive()
  } catch {
    /* 服务本来就没跑 */
  }
}

export function requestIgnoreBatteryOptimizations(): void {
  try {
    androidBridge()?.requestIgnoreBatteryOptimizations()
  } catch {
    /* 部分 ROM 不支持直接申请 */
  }
}

/** 浏览器开发环境的提示音；Tauri 由系统通知自带声音 */
export function playNotificationSound(): void {
  if (isTauri()) return
  try {
    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    const context = new Ctx()
    const play = (at: number, frequency: number): void => {
      const oscillator = context.createOscillator()
      const gain = context.createGain()
      oscillator.frequency.value = frequency
      oscillator.type = 'sine'
      gain.gain.setValueAtTime(0.0001, context.currentTime + at)
      gain.gain.exponentialRampToValueAtTime(0.12, context.currentTime + at + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + at + 0.16)
      oscillator.connect(gain)
      gain.connect(context.destination)
      oscillator.start(context.currentTime + at)
      oscillator.stop(context.currentTime + at + 0.18)
    }
    play(0, 880)
    play(0.18, 1170)
    window.setTimeout(() => void context.close(), 600)
  } catch {
    /* 提示音不是必要能力 */
  }
}
