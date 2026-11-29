/**
 * 自研更新清单的解析与改写。桌面端清单沿用 Tauri updater 的静态格式
 * （platforms 键 + 每个平台的 url/signature），因此改写 URL 后仍能交给官方内核
 * 做签名校验与安装；Android 清单是独立文件，只带 apk 的 url 与 sha256。
 */
import { applyMirror } from './mirrors'

/** 清单与安装包都挂在 GitHub Release 上，镜像前缀作用在这些原始地址前面 */
export const REPO_SLUG = 'SodaCodeSave/NenoChat'
export const RELEASE_BASE = `https://github.com/${REPO_SLUG}/releases/latest/download`

/** 联网版桌面清单 */
export const DESKTOP_MANIFEST_URL = `${RELEASE_BASE}/latest.json`
/** 一体版（内置服务端）桌面清单，产物与联网版并列发布 */
export const DESKTOP_MANIFEST_URL_INTEGRATED = `${RELEASE_BASE}/latest-integrated.json`
/** Android 清单，单独一个文件，避免混进桌面端解析 */
export const ANDROID_MANIFEST_URL = `${RELEASE_BASE}/latest-android.json`

export interface ManifestPlatform {
  url: string
  signature: string
}

export interface DesktopManifest {
  version: string
  notes?: string
  pub_date?: string
  platforms: Record<string, ManifestPlatform>
}

export interface AndroidApk {
  url: string
  /** 小写十六进制 SHA-256，下载完成后校验 */
  sha256: string
  size?: number
  /** 下载到本地后用的文件名 */
  name?: string
}

export interface AndroidManifest {
  version: string
  notes?: string
  pub_date?: string
  apk: AndroidApk
}

/** 清单元数据校验失败时的错误，调用侧据此提示「清单格式错误」 */
export class ManifestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ManifestError'
  }
}

/** 从 UA 粗判架构：目前只有 x86_64 与 arm64 两种产物 */
function archOf(userAgent: string): string {
  return /aarch64|arm64/i.test(userAgent) ? 'aarch64' : 'x86_64'
}

/**
 * 当前平台对应的 updater target 键。返回 null 表示该平台没有发布安装包，
 * 调用侧应提示不支持而不是继续检查。
 */
export function desktopTarget(platform: string, userAgent: string): string | null {
  const arch = archOf(userAgent)
  switch (platform) {
    case 'win32':
      return `windows-${arch}`
    case 'linux':
      return `linux-${arch}`
    case 'darwin':
      return `darwin-${arch}`
    default:
      return null
  }
}

/** 按平台选择清单地址：一体版用独立清单，其余用联网版 */
export function desktopManifestUrl(integrated: boolean): string {
  return integrated ? DESKTOP_MANIFEST_URL_INTEGRATED : DESKTOP_MANIFEST_URL
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 解析桌面清单。这里只做结构校验，版本高低与签名有效性分别由调用侧
 * 的 semver 比较和 updater 内核判断。
 */
export function parseDesktopManifest(raw: unknown): DesktopManifest {
  const root = asRecord(raw)
  if (!root) throw new ManifestError('更新清单不是对象')
  const version = asString(root.version).replace(/^v/i, '')
  if (!version) throw new ManifestError('更新清单缺少版本号')

  const platforms: Record<string, ManifestPlatform> = {}
  const source = asRecord(root.platforms)
  for (const [target, entry] of Object.entries(source ?? {})) {
    const item = asRecord(entry)
    if (!item) continue
    const url = asString(item.url)
    if (!url) continue
    platforms[target] = { url, signature: asString(item.signature) }
  }
  if (Object.keys(platforms).length === 0) throw new ManifestError('更新清单没有任何平台产物')

  return {
    version,
    notes: asString(root.notes),
    pub_date: asString(root.pub_date),
    platforms,
  }
}

/** 解析 Android 清单，apk 字段缺失或没有 sha256 时直接判为不可用 */
export function parseAndroidManifest(raw: unknown): AndroidManifest {
  const root = asRecord(raw)
  if (!root) throw new ManifestError('更新清单不是对象')
  const version = asString(root.version).replace(/^v/i, '')
  const apk = asRecord(root.apk)
  const url = asString(apk?.url)
  const sha256 = asString(apk?.sha256).toLowerCase()
  if (!version) throw new ManifestError('更新清单缺少版本号')
  if (!url) throw new ManifestError('更新清单缺少安装包地址')
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new ManifestError('更新清单的校验值无效')

  const size = Number(apk?.size)
  const name = asString(apk?.name)
  return {
    version,
    notes: asString(root.notes),
    pub_date: asString(root.pub_date),
    apk: {
      url,
      sha256,
      size: Number.isFinite(size) && size > 0 ? size : undefined,
      name: name || undefined,
    },
  }
}

/** 把清单里所有下载地址改写到指定镜像前缀，直连时原样返回 */
export function mirrorDesktopManifest(
  manifest: DesktopManifest,
  prefix: string,
): DesktopManifest {
  if (!prefix) return manifest
  const platforms: Record<string, ManifestPlatform> = {}
  for (const [target, entry] of Object.entries(manifest.platforms)) {
    platforms[target] = { url: applyMirror(prefix, entry.url), signature: entry.signature }
  }
  return { ...manifest, platforms }
}

/** 安卓安装包地址同样需要走镜像 */
export function mirrorAndroidApk(apk: AndroidApk, prefix: string): AndroidApk {
  if (!prefix) return apk
  return { ...apk, url: applyMirror(prefix, apk.url) }
}

/** 从文件名推断本地保存名，缺失时用版本号兜底 */
export function apkFileName(apk: AndroidApk, version: string): string {
  return apk.name || `NenoChat-${version}-android.apk`
}
