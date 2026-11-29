import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 手机端通知链路：JS 侧必须真的走原生桥，而不是落回通知插件。
 * 原生桥在 Android WebView 里由 MainActivity 注入，这里用一个假的实现顶上。
 */

interface FakeBridge {
  permissionStatus: ReturnType<typeof vi.fn>
  permissionDeclared: ReturnType<typeof vi.fn>
  requestPermission: ReturnType<typeof vi.fn>
  post: ReturnType<typeof vi.fn>
  cancelConversation: ReturnType<typeof vi.fn>
  cancelAll: ReturnType<typeof vi.fn>
  consumeClick: ReturnType<typeof vi.fn>
  openSettings: ReturnType<typeof vi.fn>
  startKeepAlive: ReturnType<typeof vi.fn>
  stopKeepAlive: ReturnType<typeof vi.fn>
  keepAliveStatus: ReturnType<typeof vi.fn>
  requestIgnoreBatteryOptimizations: ReturnType<typeof vi.fn>
}

type NotifyWindow = Window & {
  __TAURI_INTERNALS__?: unknown
  NenoNotify?: FakeBridge
  __nenoNotifyWake?: () => void
  __nenoNotifyPermissionResult?: (state: string) => void
  __nenoAppState?: (state: string) => void
}

function makeBridge(): FakeBridge {
  return {
    permissionStatus: vi.fn(() => 'granted'),
    permissionDeclared: vi.fn(() => true),
    requestPermission: vi.fn(),
    post: vi.fn(() => true),
    cancelConversation: vi.fn(),
    cancelAll: vi.fn(),
    consumeClick: vi.fn(() => ''),
    openSettings: vi.fn(),
    startKeepAlive: vi.fn(() => true),
    stopKeepAlive: vi.fn(),
    keepAliveStatus: vi.fn(() =>
      JSON.stringify({ supported: true, running: true, ignoringBatteryOptimizations: false }),
    ),
    requestIgnoreBatteryOptimizations: vi.fn(),
  }
}

function installAndroidWindow(bridge: FakeBridge): NotifyWindow {
  const fake = {
    __TAURI_INTERNALS__: {},
    NenoNotify: bridge,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  } as unknown as NotifyWindow
  vi.stubGlobal('window', fake)
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8)' })
  return fake
}

/** 每个用例重新导入，避免模块内的前后台状态在用例之间串味 */
async function loadModule() {
  return import('./system-notification')
}

let bridge: FakeBridge
let fakeWindow: NotifyWindow

beforeEach(() => {
  bridge = makeBridge()
  fakeWindow = installAndroidWindow(bridge)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('手机端通知桥', () => {
  it('检测到原生桥后不再走通知插件', async () => {
    const mod = await loadModule()
    expect(mod.hasNativeNotificationBridge()).toBe(true)
    expect(await mod.getNotificationPermission()).toBe('granted')
  })

  it('发通知时把会话 id、静音与未读总数一起交给原生层', async () => {
    const mod = await loadModule()
    const delivered = await mod.sendSystemNotification({
      title: '小禾',
      body: '在吗',
      conversationId: 'conv-1',
      silent: false,
      count: 7,
    })

    expect(delivered).toBe(true)
    expect(bridge.post).toHaveBeenCalledTimes(1)
    const payload = JSON.parse(bridge.post.mock.calls[0]![0] as string)
    expect(payload).toEqual({
      title: '小禾',
      body: '在吗',
      conversationId: 'conv-1',
      silent: false,
      count: 7,
    })
  })

  it('原生层拒绝投递时返回 false，让调用方补提示音', async () => {
    bridge.post.mockReturnValue(false)
    const mod = await loadModule()
    const delivered = await mod.sendSystemNotification({ title: 't', body: 'b' })
    expect(delivered).toBe(false)
  })

  it('权限申请等系统的异步回调，而不是立刻返回未授权', async () => {
    bridge.permissionStatus.mockReturnValue('prompt')
    const mod = await loadModule()

    const pending = mod.requestNotificationPermission()
    expect(bridge.requestPermission).toHaveBeenCalledTimes(1)
    fakeWindow.__nenoNotifyPermissionResult?.('denied')
    expect(await pending).toBe('denied')
  })

  it('冷启动时通知带进来的会话 id 只被取走一次', async () => {
    bridge.consumeClick.mockReturnValueOnce('conv-cold')
    const mod = await loadModule()

    expect(mod.consumePendingNotificationClick()).toBe('conv-cold')
    expect(mod.consumePendingNotificationClick()).toBeNull()
  })

  it('前台判定跟随 Activity 生命周期，而不是 WebView 的焦点状态', async () => {
    const mod = await loadModule()
    expect(await mod.isAppWindowFocused()).toBe(true)

    fakeWindow.__nenoAppState?.('background')
    expect(await mod.isAppWindowFocused()).toBe(false)

    fakeWindow.__nenoAppState?.('foreground')
    expect(await mod.isAppWindowFocused()).toBe(true)
  })

  it('回到前台的通知会触发业务层的跳转回调', async () => {
    const mod = await loadModule()
    const handler = vi.fn()
    mod.onSystemNotificationClick(handler)

    bridge.consumeClick.mockReturnValueOnce('conv-9')
    fakeWindow.__nenoNotifyWake?.()

    expect(handler).toHaveBeenCalledWith({ conversationId: 'conv-9' })
  })

  it('清通知按会话清，退出登录时全清', async () => {
    const mod = await loadModule()
    mod.clearConversationNotification('conv-2')
    mod.clearAllNotifications()

    expect(bridge.cancelConversation).toHaveBeenCalledWith('conv-2')
    expect(bridge.cancelAll).toHaveBeenCalledTimes(1)
  })

  it('读取后台保活状态并暴露开关', async () => {
    const mod = await loadModule()
    expect(await mod.getKeepAliveStatus()).toEqual({
      supported: true,
      running: true,
      ignoringBatteryOptimizations: false,
    })

    expect(mod.startKeepAlive()).toBe(true)
    mod.stopKeepAlive()
    mod.requestIgnoreBatteryOptimizations()
    mod.openNotificationSettings()

    expect(bridge.startKeepAlive).toHaveBeenCalledTimes(1)
    expect(bridge.stopKeepAlive).toHaveBeenCalledTimes(1)
    expect(bridge.requestIgnoreBatteryOptimizations).toHaveBeenCalledTimes(1)
    expect(bridge.openSettings).toHaveBeenCalledTimes(1)
  })
})

/* ------------------------------ 原生侧接线 ------------------------------ */

const androidRoot = new URL('../../src-tauri/gen/android/app/src/main/', import.meta.url)
const readAndroid = (relative: string): string =>
  readFileSync(new URL(relative, androidRoot), 'utf8')
const readRepoFile = (relative: string): string =>
  readFileSync(new URL(`../../../../${relative}`, import.meta.url), 'utf8')

describe('Android 原生通知接线', () => {
  it('清单声明通知权限、前台服务类型与保活服务', () => {
    const manifest = readAndroid('AndroidManifest.xml')
    expect(manifest).toContain('android.permission.POST_NOTIFICATIONS')
    expect(manifest).toContain('android.permission.FOREGROUND_SERVICE')
    expect(manifest).toContain('android.permission.FOREGROUND_SERVICE_SPECIAL_USE')
    expect(manifest).toContain('android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS')
    // 服务缺了 foregroundServiceType 在 Android 14 上直接启动失败
    expect(manifest).toContain('android:name=".NotificationKeepAliveService"')
    expect(manifest).toContain('android:foregroundServiceType="specialUse"')
  })

  it('原生层建高重要性渠道并按会话复用通知 id', () => {
    const source = readAndroid('java/com/nenochat/app/MobileNotifications.kt')
    expect(source).toContain('IMPORTANCE_HIGH')
    // 关闭提示音时走单独的静音渠道，8.0 起声音由渠道决定
    expect(source).toContain('IMPORTANCE_DEFAULT')
    expect(source).toContain('setSound(null, null)')
    expect(source).toContain('setNumber(count)')
    expect(source).toContain('setGroup(conversationId)')
    expect(source).toContain('PendingIntent.FLAG_IMMUTABLE')
  })

  it('MainActivity 注入通知桥并接管点击与生命周期', () => {
    const source = readAndroid('java/com/nenochat/app/MainActivity.kt')
    expect(source).toContain('addJavascriptInterface(NotificationBridge(), "NenoNotify")')
    expect(source).toContain('override fun onNewIntent(intent: Intent)')
    expect(source).toContain('consumeConversationExtra(intent)')
    expect(source).toContain('android.permission.POST_NOTIFICATIONS')
    expect(source).toContain('arrayOf(NOTIFICATION_PERMISSION)')
    expect(source).toContain('deliverAppState("foreground")')
    expect(source).toContain('deliverAppState("background")')
  })

  it('发布流水线会还原新增的原生文件', () => {
    const workflow = readRepoFile('.github/workflows/release-build.yml')
    expect(workflow).toContain(
      'apps/desktop/src-tauri/gen/android/app/src/main/java/com/nenochat/app/MobileNotifications.kt',
    )
  })
})
