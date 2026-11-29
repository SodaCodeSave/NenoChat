/**
 * 更新能力的平台桥：桌面端走 Rust 命令（能绕开 WebView 的 CORS 限制，
 * 且复用 updater 内核做签名校验与安装），Android 走原生下载器，
 * 浏览器没有任何更新能力。
 */
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { isTauri, platformName } from '@/platform/device'

export type UpdateHost = 'desktop' | 'android' | 'unsupported'

/** 当前安装包种类：一体版有独立发布清单 */
export type AppVariant = 'regular' | 'integrated'

/** 原生侧进度事件名，桌面与 Android 各自实现但统一到这里 */
const PROGRESS_EVENT = 'update-progress'

/** Android 原生桥对外暴露的全局对象名 */
const ANDROID_BRIDGE = 'NenoUpdater'

interface AndroidBridge {
  /** 原生侧的统一入口：按 id 异步回传结果 */
  call(id: number, method: string, args: string): void
}

declare global {
  interface Window {
    NenoUpdater?: AndroidBridge
    __nenoUpdateCallback?: (id: number, payload: string) => void
    __nenoUpdateProgress?: (payload: string) => void
  }
}

/** 判断当前运行环境能用哪种更新通道 */
export function updateHost(): UpdateHost {
  if (!isTauri()) return 'unsupported'
  const platform = platformName()
  if (platform === 'android') {
    return typeof window !== 'undefined' && window[ANDROID_BRIDGE] ? 'android' : 'unsupported'
  }
  if (platform === 'win32' || platform === 'darwin' || platform === 'linux') return 'desktop'
  return 'unsupported'
}

/** 一体版与联网版共用同一套更新流程，只是清单地址不同 */
export async function appVariant(): Promise<AppVariant> {
  try {
    const variant = await invoke<string>('update_variant')
    return variant === 'integrated' ? 'integrated' : 'regular'
  } catch {
    return 'regular'
  }
}

/* ------------------------------ 桌面端 ------------------------------ */

/** 拉取文本（清单文件），失败时抛出带状态码的错误 */
export async function desktopFetchText(url: string, timeoutMs = 15_000): Promise<string> {
  return invoke<string>('update_fetch', { url, timeoutMs })
}

/** 探测镜像延迟，失败返回 null 而不是抛错，方便并发测速 */
export async function desktopProbe(url: string, timeoutMs = 4_000): Promise<number | null> {
  try {
    const ms = await invoke<number>('update_probe', { url, timeoutMs })
    return Number.isFinite(ms) && ms >= 0 ? ms : null
  } catch {
    return null
  }
}

/**
 * 下载并安装桌面更新。清单已按选定镜像改写，签名校验与实际安装
 * 仍由 updater 内核负责；Windows 上安装器会接管并结束当前进程。
 */
export async function desktopInstall(
  rawJson: unknown,
  onProgress: (progress: number) => void,
): Promise<void> {
  let unlisten: UnlistenFn | null = null
  try {
    unlisten = await listen<{ downloaded: number; total: number }>(PROGRESS_EVENT, (event) => {
      const { downloaded, total } = event.payload
      if (total > 0) onProgress(Math.min(downloaded / total, 1))
    })
    await invoke('update_install', { rawJson })
  } finally {
    unlisten?.()
  }
}

/* ------------------------------ Android ------------------------------ */

interface AndroidReply<T> {
  ok: boolean
  data?: T
  error?: string
}

/** 原生调用序号，用于把异步回调配对回各自的 Promise */
let nextCallId = 1
const pendingCalls = new Map<
  number,
  {
    resolve: (value: unknown) => void
    reject: (reason: Error) => void
    timer: ReturnType<typeof setTimeout> | null
  }
>()

/** 全局回调只需挂一次，重复挂载会覆盖同名的旧闭包 */
let androidGlobalsReady = false

function ensureAndroidGlobals(): void {
  if (androidGlobalsReady) return
  androidGlobalsReady = true
  window.__nenoUpdateCallback = (id, payload) => {
    const entry = pendingCalls.get(id)
    if (!entry) return
    pendingCalls.delete(id)
    if (entry.timer) clearTimeout(entry.timer)
    try {
      const reply = JSON.parse(payload) as AndroidReply<unknown>
      if (reply.ok) entry.resolve(reply.data)
      else entry.reject(new Error(reply.error || '原生更新失败'))
    } catch {
      entry.reject(new Error('原生更新返回了无法解析的结果'))
    }
  }
}

/** 用户主动中断下载时抛出的错误，调用侧据此静默收尾 */
export class UpdateCancelled extends Error {
  constructor() {
    super('已取消更新')
    this.name = 'UpdateCancelled'
  }
}

/** 当前正在进行的下载对应的调用序号，取消时用来打断等待中的 Promise */
let downloadingCallId: number | null = null

/** 调用 Android 原生更新器；不传超时表示由原生侧自行结束（下载） */
function androidCall<T>(
  method: string,
  args: Record<string, unknown> = {},
  timeoutMs?: number,
  onId?: (id: number) => void,
): Promise<T> {
  const bridge = window[ANDROID_BRIDGE]
  if (!bridge) return Promise.reject(new Error('当前安装包不支持应用内更新'))
  ensureAndroidGlobals()

  const id = nextCallId++
  onId?.(id)
  return new Promise<T>((resolve, reject) => {
    const timer = timeoutMs
      ? setTimeout(() => {
          pendingCalls.delete(id)
          reject(new Error('操作超时'))
        }, timeoutMs)
      : null
    pendingCalls.set(id, {
      resolve: (value) => resolve(value as T),
      reject,
      timer,
    })
    try {
      bridge.call(id, method, JSON.stringify(args))
    } catch (e) {
      pendingCalls.delete(id)
      if (timer) clearTimeout(timer)
      reject(e instanceof Error ? e : new Error(String(e)))
    }
  })
}

export function androidFetchText(url: string, timeoutMs = 15_000): Promise<string> {
  return androidCall<string>('fetch', { url, timeoutMs }, timeoutMs + 5_000)
}

export async function androidProbe(url: string, timeoutMs = 4_000): Promise<number | null> {
  try {
    const ms = await androidCall<number>('probe', { url, timeoutMs }, timeoutMs + 2_000)
    return Number.isFinite(ms) && ms >= 0 ? ms : null
  } catch {
    return null
  }
}

/** 系统是否允许本应用安装未知来源的 APK（Android 8 起按应用单独授权） */
export function androidCanInstall(): Promise<boolean> {
  return androidCall<boolean>('canInstall', {}, 5_000)
}

/** 跳到「安装未知应用」授权页，用户返回后需要重新检查 */
export function androidOpenInstallSettings(): Promise<void> {
  return androidCall<void>('openInstallSettings', {}, 5_000)
}

/**
 * 下载 APK 并校验 SHA-256。进度通过原生 → 页面回调转发，
 * 校验失败时原生侧会删掉半截文件并返回错误。
 */
export async function androidDownload(
  options: { url: string; sha256: string; fileName: string },
  onProgress: (progress: number) => void,
): Promise<string> {
  ensureAndroidGlobals()
  const previous = window.__nenoUpdateProgress
  window.__nenoUpdateProgress = (payload) => {
    previous?.(payload)
    try {
      const data = JSON.parse(payload) as { downloaded?: number; total?: number }
      if (data.total && data.total > 0 && typeof data.downloaded === 'number') {
        onProgress(Math.min(data.downloaded / data.total, 1))
      }
    } catch {
      // 进度包解析失败不影响下载本身
    }
  }
  try {
    return await androidCall<string>('download', options, undefined, (id) => {
      downloadingCallId = id
    })
  } finally {
    downloadingCallId = null
    window.__nenoUpdateProgress = previous
  }
}

/** 拉起系统安装器；安装界面出现后本应用退到后台，完成后需用户手动回到应用 */
export function androidInstall(path: string): Promise<void> {
  return androidCall<void>('install', { path }, 30_000)
}

/**
 * 取消正在进行的下载。等待中的下载 Promise 会以 UpdateCancelled 结束，
 * 原生侧收到 cancel 后删掉半截文件。
 */
export function androidCancelDownload(): void {
  if (downloadingCallId !== null) {
    const entry = pendingCalls.get(downloadingCallId)
    pendingCalls.delete(downloadingCallId)
    if (entry) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(new UpdateCancelled())
    }
    downloadingCallId = null
  }
  void androidCall<void>('cancel', {}, 3_000).catch(() => {
    // 取消失败无需打扰用户
  })
}
