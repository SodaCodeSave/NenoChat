import { reactive } from 'vue'
import { relaunch } from '@tauri-apps/plugin-process'
import { platformName } from '@/platform/device'
import { compareSemver, readLastCheck, shouldCheckNow, writeLastCheck } from '@/platform/update-check'
import { CLIENT_VERSION } from '@/version'
import {
  DIRECT_PREFIX,
  allPrefixes,
  apiCandidates,
  applyMirror,
  loadSourceConfig,
  mirrorCandidates,
  saveSourceConfig,
  sortProbes,
  type ProbeResult,
  type UpdateSourceConfig,
} from '@/platform/update/mirrors'
import {
  PROBE_URL,
  RELEASES_API,
  ReleaseError,
  buildKernelPayload,
  formatSize,
  parseRelease,
  planUpdate,
  stripDownloadTable,
  type AppVariant,
  type DesktopPlan,
  type ReleaseInfo,
  type UpdatePlan,
} from '@/platform/update/releases'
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

/** 发现的新版本：发布信息 + 本机该装哪个包 */
interface PendingUpdate {
  release: ReleaseInfo
  plan: UpdatePlan
}

interface UpdaterState {
  status: UpdaterStatus
  error: string
  errorPhase: 'check' | 'install' | null
  /** 新版本号 */
  version: string
  /** 更新说明（已剔除下载表格） */
  notes: string
  /** 新安装包体积，未知时为空 */
  size: string
  /** 下载进度 0~1，未开始时为 0 */
  progress: number
  dialogOpen: boolean
  /** 当前可用的更新通道 */
  host: UpdateHost
  /** 本次检查/安装实际使用的镜像前缀，空串表示 GitHub 直连 */
  mirror: string
  /** 版本检测走的通道：直连 api.github.com 或某个镜像 */
  apiVia: string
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
  errorPhase: null,
  version: '',
  notes: '',
  size: '',
  progress: 0,
  dialogOpen: false,
  host: updateHost(),
  mirror: '',
  apiVia: '',
  probes: [],
  probing: false,
  checkedAt: 0,
})

/** 检查结果要在安装阶段复用，模块内持有即可 */
let pending: PendingUpdate | null = null

/** 用户选择的更新源配置，变更后立即落盘 */
const source = reactive<UpdateSourceConfig>(loadSourceConfig())

/** 启动后延迟几秒再检查，避开启动高峰期的网络竞争 */
const STARTUP_DELAY_MS = 6000

/** 单个镜像的探测超时，太长会让自动测速拖慢启动检查 */
const PROBE_TIMEOUT_MS = 4000

/** 版本接口直连超时：超过这个时间说明 api.github.com 走不通，换镜像 */
const API_TIMEOUT_MS = 12_000

/** 按平台拉文本，桌面走 Rust、安卓走原生下载器 */
function fetchText(url: string, timeoutMs: number): Promise<string> {
  return state.host === 'android'
    ? androidFetchText(url, timeoutMs)
    : desktopFetchText(url, timeoutMs)
}

function probeUrl(url: string, timeoutMs: number): Promise<number | null> {
  return state.host === 'android' ? androidProbe(url, timeoutMs) : desktopProbe(url, timeoutMs)
}

/* ------------------------------ 版本检测 ------------------------------ */

/**
 * 拉取最新发布信息。先直连 api.github.com（官方接口最可靠），
 * 失败再借用镜像转发——只有部分镜像代理 api 域，逐个试过就放弃。
 */
async function loadRelease(): Promise<{ release: ReleaseInfo; via: string }> {
  const request = async (url: string): Promise<ReleaseInfo> => {
    const text = await fetchText(url, API_TIMEOUT_MS)
    try {
      return parseRelease(JSON.parse(text) as unknown)
    } catch (e) {
      if (e instanceof ReleaseError) throw e
      throw new ReleaseError('版本接口返回的内容不是合法 JSON')
    }
  }

  try {
    return { release: await request(RELEASES_API), via: '' }
  } catch (directError) {
    for (const prefix of apiCandidates(source).slice(0, 3)) {
      try {
        const release = await request(applyMirror(prefix, RELEASES_API))
        return { release, via: prefix }
      } catch {
        // 这个镜像不代理 api 域，换下一个
      }
    }
    throw directError
  }
}

/* ------------------------------ 镜像测速 ------------------------------ */

async function probeOnce(prefix: string): Promise<ProbeResult> {
  const ms = await probeUrl(applyMirror(prefix, PROBE_URL), PROBE_TIMEOUT_MS)
  return { prefix, ms }
}

/**
 * 并发探测所有镜像（含直连），结果写进状态供设置页展示。
 * 测速靶子是 Release 里的一个小文件，走的是安装包同一个下载通道。
 */
export async function refreshMirrorProbes(): Promise<ProbeResult[]> {
  state.host = updateHost()
  if (state.host === 'unsupported' || state.probing) return state.probes
  state.probing = true
  try {
    const prefixes = [...allPrefixes(source), DIRECT_PREFIX]
    const results = await Promise.all(prefixes.map((prefix) => probeOnce(prefix)))
    state.probes = sortProbes(results)
    return state.probes
  } finally {
    state.probing = false
  }
}

/** 按配置决定下载用的镜像顺序，自动模式先测速 */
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

/* ------------------------------ 检查更新 ------------------------------ */

/**
 * 检查更新。auto 为 true 表示启动时后台检查：一切静默，只有发现新版本才弹窗；
 * auto 为 false 表示设置页手动触发：结果无论新旧都给出反馈。
 */
export async function checkForUpdates(auto: boolean): Promise<void> {
  state.host = updateHost()
  if (state.host === 'unsupported') {
    if (!auto) {
      state.status = 'error'
      state.errorPhase = 'check'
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
  state.errorPhase = null
  pending = null
  state.version = ''
  state.notes = ''
  state.size = ''
  try {
    const { release, via } = await loadRelease()
    state.apiVia = via

    state.checkedAt = Date.now()
    writeLastCheck(state.checkedAt)

    // 版本没变就直接收工：日常检查不该为了测速多等几秒
    if (compareSemver(release.version, CLIENT_VERSION) <= 0) {
      state.status = 'up-to-date'
      state.version = ''
      state.notes = ''
      state.size = ''
      if (!auto) state.dialogOpen = true
      return
    }

    const variant: AppVariant = state.host === 'android' ? 'regular' : await appVariant()
    const plan = planUpdate(release, {
      variant,
      platform: platformName(),
      userAgent: navigator.userAgent,
    })

    // 镜像顺序按配置挑一次，安装阶段沿用同一个选择，保证下载地址一致
    const order = await resolveMirrorOrder()
    state.mirror = order[0] ?? ''

    pending = { release, plan }
    state.version = release.version
    state.notes = stripDownloadTable(release.notes)
    state.size = formatSize(
      plan.kind === 'desktop' ? plan.installer.size : plan.apk.size,
    )
    state.progress = 0
    state.status = 'available'
    state.dialogOpen = true
  } catch (e) {
    state.status = 'error'
    state.errorPhase = 'check'
    state.error = describeError(e)
    state.checkedAt = Date.now()
    writeLastCheck(state.checkedAt)
    if (!auto) state.dialogOpen = true
    // 后台检查失败不打扰用户，错误只留在状态里供设置页查看
  }
}

/** 把内部错误翻译成用户能看懂的提示，解析类错误保留原始信息 */
function describeError(error: unknown): string {
  if (error instanceof ReleaseError) return `版本检测失败：${error.message}`
  const message = error instanceof Error ? error.message : String(error)
  if (/timeout|timed out|超时/i.test(message)) return '连接 GitHub 超时，检查一下网络或代理'
  // 匿名调用 API 每小时 60 次，手动狂点也会撞上限流
  if (/403|rate limit/i.test(message)) return 'GitHub 接口触发限流，过几分钟再试'
  if (/Failed to fetch|NetworkError|network|连接|request/i.test(message)) {
    return `网络请求失败：${message}`
  }
  return message
}

/* ------------------------------ 安装 ------------------------------ */

/** 桌面端：取出同名 .sig 内容，拼成内核载荷后交给官方安装逻辑 */
async function installDesktop(release: ReleaseInfo, plan: DesktopPlan): Promise<void> {
  const signatureUrl = applyMirror(state.mirror, plan.signature.url)
  const signatureText = await fetchText(signatureUrl, API_TIMEOUT_MS)
  const payload = buildKernelPayload(release, plan, signatureText, state.mirror)

  state.status = 'downloading'
  state.progress = 0
  await desktopInstall(payload, (progress) => {
    state.progress = progress
    if (progress >= 1) state.status = 'installing'
  })
  state.status = 'installing'
  // Windows 的安装器已经接管进程，这里的重启只对 Linux/macOS 生效
  await relaunch()
}

/** Android：确认安装权限后用摘要校验安装包，再交给系统安装器 */
async function installAndroid(plan: Extract<UpdatePlan, { kind: 'android' }>): Promise<void> {
  const allowed = await androidCanInstall()
  if (!allowed) {
    state.status = 'needs-permission'
    state.error = '需要在系统设置里允许 NenoChat 安装应用，才能完成更新'
    return
  }
  if (!plan.apk.sha256) {
    throw new ReleaseError('该版本缺少安装包摘要，无法校验完整性')
  }

  state.status = 'downloading'
  state.progress = 0
  const path = await androidDownload(
    {
      url: applyMirror(state.mirror, plan.apk.url),
      sha256: plan.apk.sha256,
      fileName: plan.apk.name,
    },
    (progress) => {
      state.progress = progress
    },
  )
  state.status = 'installing'
  await androidInstall(path)
  // 安装器接管前台，用户装完回来会看到新版本；安装包留到下次下载前再清
  state.dialogOpen = false
  state.status = 'idle'
}

/** 下载并安装已发现的更新 */
export async function installUpdate(): Promise<void> {
  if (!pending || state.status === 'downloading' || state.status === 'installing') return
  state.error = ''
  state.errorPhase = null
  try {
    if (pending.plan.kind === 'desktop') {
      await installDesktop(pending.release, pending.plan)
    } else {
      await installAndroid(pending.plan)
    }
  } catch (e) {
    // 用户主动取消不当作失败，状态已经由 cancelDownload 收尾
    if (e instanceof UpdateCancelled) return
    state.status = 'error'
    state.errorPhase = 'install'
    state.error = describeError(e)
    state.dialogOpen = true
  }
}

export function retryUpdate(): void {
  if (state.errorPhase === 'check') void checkForUpdates(false)
  else if (state.errorPhase === 'install') void installUpdate()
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
