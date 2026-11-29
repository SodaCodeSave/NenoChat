import { reactive } from 'vue'
import { relaunch } from '@tauri-apps/plugin-process'
import { platformName } from '@/platform/device'
import { compareSemver, readLastCheck, shouldCheckNow, writeLastCheck } from '@/platform/update-check'
import { CLIENT_VERSION } from '@/version'
import {
  DIRECT_PREFIX,
  allPrefixes,
  applyMirror,
  loadSourceConfig,
  mirrorCandidates,
  saveSourceConfig,
  sortProbes,
  type ProbeResult,
  type UpdateSourceConfig,
} from '@/platform/update/mirrors'
import {
  ANDROID_MANIFEST_URL,
  ManifestError,
  apkFileName,
  desktopManifestUrl,
  desktopTarget,
  mirrorAndroidApk,
  mirrorDesktopManifest,
  parseAndroidManifest,
  parseDesktopManifest,
  type AndroidManifest,
  type DesktopManifest,
} from '@/platform/update/manifest'
import {
  UpdateCancelled,
  androidCanInstall,
  androidCancelDownload,
  androidDownload,
  androidFetchText,
  androidInstall,
  androidOpenInstallSettings,
  androidProbe,
  appVariant,
  desktopFetchText,
  desktopInstall,
  desktopProbe,
  updateHost,
  type UpdateHost,
} from '@/platform/update/bridge'

export type UpdaterStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'installing'
  /** Android 上缺少「安装未知应用」授权，需要用户去系统设置打开 */
  | 'needs-permission'
  | 'error'

/** 检查结果里带出来的待安装更新 */
type PendingManifest =
  | { kind: 'desktop'; manifest: DesktopManifest; target: string }
  | { kind: 'android'; manifest: AndroidManifest }

interface UpdaterState {
  status: UpdaterStatus
  error: string
  /** 新版本号 */
  version: string
  /** 更新说明（Release Notes 正文） */
  notes: string
  /** 下载进度 0~1，未开始时为 0 */
  progress: number
  dialogOpen: boolean
  /** 当前可用的更新通道 */
  host: UpdateHost
  /** 本次检查/安装实际使用的镜像前缀，空串表示 GitHub 直连 */
  mirror: string
  /** 镜像测速结果，供设置页展示 */
  probes: ProbeResult[]
  /** 是否正在测速 */
  probing: boolean
  /** 最近一次检查完成的时间戳，0 表示本次会话还没检查过 */
  checkedAt: number
}

const state = reactive<UpdaterState>({
  status: 'idle',
  error: '',
  version: '',
  notes: '',
  progress: 0,
  dialogOpen: false,
  host: updateHost(),
  mirror: '',
  probes: [],
  probing: false,
  checkedAt: 0,
})

/** 检查结果要在安装阶段复用，模块内持有即可 */
let pending: PendingManifest | null = null

/** 用户选择的更新源配置，变更后立即落盘 */
const source = reactive<UpdateSourceConfig>(loadSourceConfig())

/** 启动后延迟几秒再检查，避开启动高峰期的网络竞争 */
const STARTUP_DELAY_MS = 6000

/** 单个镜像的探测超时，太长会让自动测速拖慢启动检查 */
const PROBE_TIMEOUT_MS = 4000

/** 当前安装包对应的发布清单地址 */
async function manifestUrlOf(host: UpdateHost): Promise<string> {
  if (host === 'android') return ANDROID_MANIFEST_URL
  const variant = await appVariant()
  return desktopManifestUrl(variant === 'integrated')
}

async function probeOnce(prefix: string, url: string): Promise<ProbeResult> {
  const target = applyMirror(prefix, url)
  const ms =
    state.host === 'android'
      ? await androidProbe(target, PROBE_TIMEOUT_MS)
      : await desktopProbe(target, PROBE_TIMEOUT_MS)
  return { prefix, ms }
}

/**
 * 并发探测所有镜像（含直连），结果写进状态供设置页展示。
 * 返回按延迟升序的候选列表。
 */
export async function refreshMirrorProbes(): Promise<ProbeResult[]> {
  state.host = updateHost()
  if (state.host === 'unsupported' || state.probing) return state.probes
  state.probing = true
  try {
    const url = await manifestUrlOf(state.host)
    const prefixes = [...allPrefixes(source), DIRECT_PREFIX]
    const results = await Promise.all(prefixes.map((prefix) => probeOnce(prefix, url)))
    state.probes = sortProbes(results)
    return state.probes
  } finally {
    state.probing = false
  }
}

/** 按配置决定本次检查的镜像尝试顺序，自动模式先测速 */
async function resolveMirrorOrder(): Promise<string[]> {
  if (source.mode === 'direct') return [DIRECT_PREFIX]
  if (source.mode === 'fixed') return mirrorCandidates(source)

  const probes = await refreshMirrorProbes()
  // 直连也测了，但只作为兜底：镜像全灭时它自然排到第一位
  return mirrorCandidates(
    source,
    probes.map((item) => item.prefix),
  )
}

async function fetchManifestText(url: string): Promise<string> {
  return state.host === 'android' ? androidFetchText(url) : desktopFetchText(url)
}

/**
 * 依次尝试候选镜像拉清单。测速选出的顺序已经能避开坏镜像，
 * 这里仍保留逐个回退，防止测速通过但取文件失败的半残镜像。
 */
async function loadManifest(order: string[], url: string): Promise<{ text: string; prefix: string }> {
  let lastError: Error | null = null
  for (const prefix of order) {
    try {
      const text = await fetchManifestText(applyMirror(prefix, url))
      return { text, prefix }
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e))
    }
  }
  throw lastError ?? new Error('所有更新源都不可用')
}

/**
 * 检查更新。auto 为 true 表示启动时后台检查：一切静默，只有发现新版本才弹窗；
 * auto 为 false 表示设置页手动触发：结果无论新旧都给出反馈。
 */
export async function checkForUpdates(auto: boolean): Promise<void> {
  state.host = updateHost()
  if (state.host === 'unsupported') {
    if (!auto) {
      state.status = 'error'
      state.error = '当前环境不支持应用内更新'
      state.dialogOpen = true
    }
    return
  }
  if (state.status === 'checking' || state.status === 'downloading' || state.status === 'installing') {
    return
  }

  state.status = 'checking'
  state.error = ''
  try {
    const url = await manifestUrlOf(state.host)
    const order = await resolveMirrorOrder()
    const { text, prefix } = await loadManifest(order, url)
    const parsed = JSON.parse(text) as unknown

    let next: PendingManifest
    if (state.host === 'android') {
      next = { kind: 'android', manifest: parseAndroidManifest(parsed) }
    } else {
      const manifest = parseDesktopManifest(parsed)
      const target = desktopTarget(platformName(), navigator.userAgent)
      if (!target) throw new ManifestError('当前平台没有对应的安装包')
      if (!manifest.platforms[target]) throw new ManifestError('新版本没有提供当前平台的安装包')
      next = { kind: 'desktop', manifest, target }
    }

    state.mirror = prefix
    state.checkedAt = Date.now()
    writeLastCheck(state.checkedAt)

    if (compareSemver(next.manifest.version, CLIENT_VERSION) <= 0) {
      state.status = 'up-to-date'
      state.version = ''
      state.notes = ''
      if (!auto) state.dialogOpen = true
      return
    }

    pending = next
    state.version = next.manifest.version
    state.notes = next.manifest.notes ?? ''
    state.progress = 0
    state.status = 'available'
    state.dialogOpen = true
  } catch (e) {
    state.status = 'error'
    state.error = describeError(e)
    state.checkedAt = Date.now()
    writeLastCheck(state.checkedAt)
    // 后台检查失败不打扰用户，错误只留在状态里供设置页查看
  }
}

/** 把内部错误翻译成用户能看懂的提示，解析类错误保留原始信息 */
function describeError(error: unknown): string {
  if (error instanceof ManifestError) return `更新清单异常：${error.message}`
  const message = error instanceof Error ? error.message : String(error)
  if (/timeout|timed out|超时/i.test(message)) return '网络超时，换个镜像或稍后再试'
  if (/Failed to fetch|NetworkError|network|连接|request/i.test(message)) {
    return `网络请求失败：${message}`
  }
  return message
}

/** 桌面端：把清单里的地址改写到选定镜像后交给 updater 内核下载安装 */
async function installDesktop(next: Extract<PendingManifest, { kind: 'desktop' }>): Promise<void> {
  const mirrored = mirrorDesktopManifest(next.manifest, state.mirror)
  state.status = 'downloading'
  state.progress = 0
  await desktopInstall(mirrored, (progress) => {
    state.progress = progress
    if (progress >= 1) state.status = 'installing'
  })
  state.status = 'installing'
  // Windows 的安装器已经接管进程，这里的重启只对 Linux/macOS 生效
  await relaunch()
}

/** Android：系统允许安装未知来源后，下载校验再由系统安装器覆盖安装 */
async function installAndroid(next: Extract<PendingManifest, { kind: 'android' }>): Promise<void> {
  const allowed = await androidCanInstall()
  if (!allowed) {
    state.status = 'needs-permission'
    state.error = '需要在系统设置里允许 NenoChat 安装应用，才能完成更新'
    return
  }

  const apk = mirrorAndroidApk(next.manifest.apk, state.mirror)
  state.status = 'downloading'
  state.progress = 0
  const path = await androidDownload(
    { url: apk.url, sha256: apk.sha256, fileName: apkFileName(apk, next.manifest.version) },
    (progress) => {
      state.progress = progress
    },
  )
  state.status = 'installing'
  await androidInstall(path)
  // 安装器接管前台，用户装完回来会看到新版本；安装包留到下次下载前再清，
  // 现在删掉可能让系统安装器读不到已交给它的文件
  state.dialogOpen = false
  state.status = 'idle'
}

/** 下载并安装已发现的更新 */
export async function installUpdate(): Promise<void> {
  if (!pending || state.status === 'downloading' || state.status === 'installing') return
  state.error = ''
  try {
    if (pending.kind === 'desktop') await installDesktop(pending)
    else await installAndroid(pending)
  } catch (e) {
    // 用户主动取消不当作失败，状态已经由 cancelDownload 收尾
    if (e instanceof UpdateCancelled) return
    state.status = 'error'
    state.error = describeError(e)
    state.dialogOpen = true
  }
}

/** 缺少安装权限时跳系统设置，用户返回后再点一次立即更新 */
export async function requestInstallPermission(): Promise<void> {
  try {
    await androidOpenInstallSettings()
    state.status = 'available'
    state.error = ''
  } catch (e) {
    state.error = describeError(e)
  }
}

export function dismissUpdateDialog(): void {
  state.dialogOpen = false
  if (
    state.status === 'up-to-date' ||
    state.status === 'available' ||
    state.status === 'needs-permission'
  ) {
    state.status = 'idle'
  }
}

/** 中断 Android 下载并清掉半截文件，桌面端下载由内核独占，关掉窗口即可 */
export function cancelDownload(): void {
  if (state.host !== 'android' || state.status !== 'downloading') return
  androidCancelDownload()
  state.status = 'idle'
  state.progress = 0
  state.dialogOpen = false
}

/* ------------------------------ 更新源配置 ------------------------------ */

/** 只读状态，供弹窗与设置页共享 */
export function updaterState(): UpdaterState {
  return state
}

/** 当前更新源配置（响应式，UI 可直接读写） */
export function updateSource(): UpdateSourceConfig {
  return source
}

/** 修改更新源并落盘，自动模式需要重新测速 */
export async function applySourcePatch(patch: Partial<UpdateSourceConfig>): Promise<void> {
  Object.assign(source, patch)
  saveSourceConfig({ ...source, custom: [...source.custom] })
  state.probes = []
  await refreshMirrorProbes()
}

/** 面板里展示用的镜像名称：直连单独命名 */
export function mirrorLabel(prefix: string): string {
  return prefix ? prefix.replace(/^https?:\/\//, '').replace(/\/$/, '') : 'GitHub 直连'
}

/** 设置页首次打开时补一次测速，没有结果才跑 */
export async function ensureMirrorProbes(): Promise<void> {
  if (state.probes.length > 0 || state.probing) return
  await refreshMirrorProbes()
}

/**
 * 启动时的自动检查入口：限频每日一次，延迟执行避免挤占启动期网络。
 * 返回值只是方便测试观察，不参与 UI。
 */
export function scheduleStartupCheck(
  delayMs: number = STARTUP_DELAY_MS,
  timer: (fn: () => void, ms: number) => void = setTimeout,
): boolean {
  if (updateHost() === 'unsupported') return false
  if (!shouldCheckNow(readLastCheck(), Date.now())) return false
  timer(() => {
    void checkForUpdates(true)
  }, delayMs)
  return true
}
