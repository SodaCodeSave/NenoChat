/**
 * 版本检测的数据层：直接读 GitHub Releases API，不再维护任何清单文件。
 *
 * API 一次返回 tag、发布说明与全部资产（含 sha256 摘要），客户端按平台挑出
 * 安装包和同名 `.sig`，再拼成 updater 内核需要的结构。镜像前缀只作用在
 * 安装包与签名的下载地址上，版本检测本身走 api.github.com。
 */
import { applyMirror } from './mirrors'

export const REPO_SLUG = 'SodaCodeSave/NenoChat'
/** 版本检测入口，镜像不参与这一步 */
export const RELEASES_API = `https://api.github.com/repos/${REPO_SLUG}/releases/latest`
/** 镜像测速用的固定靶子，只是一个 1KB 的小文件，内容不参与解析 */
export const PROBE_URL = `https://github.com/${REPO_SLUG}/releases/latest/download/latest.json`

export interface ReleaseAsset {
  name: string
  size: number
  /** 原始 GitHub 下载地址，拼接镜像前缀后交给下载器 */
  url: string
  /** 小写十六进制 SHA-256；老资产可能没有摘要 */
  sha256: string
}

export interface ReleaseInfo {
  /** 去掉 v 前缀的版本号 */
  version: string
  /** 原始 tag，下载地址里要用 */
  tag: string
  notes: string
  publishedAt: string
  prerelease: boolean
  assets: ReleaseAsset[]
}

/** 当前安装的是联网版还是一体版，决定挑哪一套安装包 */
export type AppVariant = 'regular' | 'integrated'

export interface DesktopPlan {
  kind: 'desktop'
  target: string
  /** 安装包资产 */
  installer: ReleaseAsset
  /** 与安装包同名的签名资产，内容是一行 minisign 签名 */
  signature: ReleaseAsset
}

export interface AndroidPlan {
  kind: 'android'
  apk: ReleaseAsset
}

export type UpdatePlan = DesktopPlan | AndroidPlan

/** 安装包命名规则由 tauri-bundler 决定，这里按变体与平台各写一条 */
const INSTALLER_RULES: Record<AppVariant, Partial<Record<string, RegExp>>> = {
  regular: {
    win32: /^NenoChat_\d.*x64-setup\.exe$/i,
    linux: /^NenoChat_\d.*\.AppImage$/i,
  },
  integrated: {
    win32: /^NenoChat-Integrated_\d.*x64-setup\.exe$/i,
  },
}

const ANDROID_RULE = /\.apk$/i

/** API 结构校验失败 */
export class ReleaseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReleaseError'
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** 摘要字段形如 `sha256:abc...`，只接受 sha256 且长度正确 */
function parseDigest(value: unknown): string {
  const digest = asString(value).toLowerCase()
  if (!digest.startsWith('sha256:')) return ''
  const hash = digest.slice('sha256:'.length)
  return /^[0-9a-f]{64}$/.test(hash) ? hash : ''
}

/** 解析 Releases API 的响应；只取客户端真正用到的字段 */
export function parseRelease(raw: unknown): ReleaseInfo {
  const root = asRecord(raw)
  if (!root) throw new ReleaseError('版本接口返回的不是对象')

  const tag = asString(root.tag_name)
  const version = tag.replace(/^v/i, '')
  if (!version) throw new ReleaseError('版本接口缺少 tag_name')
  if (root.draft === true) throw new ReleaseError('最新版本还是草稿状态')

  const assets: ReleaseAsset[] = []
  const list = Array.isArray(root.assets) ? root.assets : []
  for (const entry of list) {
    const item = asRecord(entry)
    if (!item) continue
    const name = asString(item.name)
    const url = asString(item.browser_download_url)
    if (!name || !url) continue
    const size = Number(item.size)
    assets.push({
      name,
      url,
      size: Number.isFinite(size) && size > 0 ? size : 0,
      sha256: parseDigest(item.digest),
    })
  }
  if (assets.length === 0) throw new ReleaseError('该版本没有任何构建产物')

  return {
    version,
    tag,
    notes: asString(root.body).trim(),
    publishedAt: asString(root.published_at) || asString(root.created_at),
    prerelease: root.prerelease === true,
    assets,
  }
}

/** 找同名签名资产：tauri 的 updater 产物就是 `<安装包>.sig` */
export function findSignature(assets: ReleaseAsset[], installer: ReleaseAsset): ReleaseAsset | null {
  const expected = `${installer.name}.sig`
  return assets.find((asset) => asset.name === expected) ?? null
}

/** 按资产名挑安装包；没有匹配项返回 null */
export function findInstaller(
  release: ReleaseInfo,
  variant: AppVariant,
  platform: string,
): ReleaseAsset | null {
  const rule = INSTALLER_RULES[variant][platform]
  if (!rule) return null
  return release.assets.find((asset) => rule.test(asset.name)) ?? null
}

/** 当前平台对应的 updater 目标键，与内核的查找顺序保持一致 */
export function desktopTarget(platform: string, userAgent: string): string | null {
  const arch = /aarch64|arm64/i.test(userAgent) ? 'aarch64' : 'x86_64'
  // 内核用 "windows" 而不是 node 的 "win32"
  const os = platform === 'win32' ? 'windows' : platform
  if (os === 'windows' || os === 'linux' || os === 'darwin') return `${os}-${arch}`
  return null
}

/**
 * 把发布信息换算成待安装计划。桌面端必须同时找到安装包与签名，
 * 缺签名就不能装（宁可报错也不放弃来源校验）。
 */
export function planUpdate(
  release: ReleaseInfo,
  options: { variant: AppVariant; platform: string; userAgent: string },
): UpdatePlan {
  const { variant, platform, userAgent } = options

  if (platform === 'android') {
    const apk = release.assets.find((asset) => ANDROID_RULE.test(asset.name))
    if (!apk) throw new ReleaseError('该版本没有安卓安装包')
    return { kind: 'android', apk }
  }

  const target = desktopTarget(platform, userAgent)
  if (!target) throw new ReleaseError('当前平台不支持应用内更新')
  const installer = findInstaller(release, variant, platform)
  if (!installer) throw new ReleaseError('该版本没有当前平台的安装包')

  const signature = findSignature(release.assets, installer)
  if (!signature) {
    throw new ReleaseError(`该版本缺少签名文件（${installer.name}.sig），已阻止自动安装`)
  }
  return { kind: 'desktop', target, installer, signature }
}

/** updater 内核要求的清单结构，只在内存里生成，不落盘 */
export interface KernelPayload {
  version: string
  notes: string
  pub_date: string
  platforms: Record<string, { url: string; signature: string }>
}

/**
 * 组装交给 `Updater::restore_update` 的对象。下载地址已经按选定镜像改写，
 * 签名内容来自同名 `.sig` 资产。
 */
export function buildKernelPayload(
  release: ReleaseInfo,
  plan: DesktopPlan,
  signatureText: string,
  mirrorPrefix: string,
): KernelPayload {
  return {
    version: release.version,
    notes: release.notes,
    pub_date: release.publishedAt,
    platforms: {
      [plan.target]: {
        url: applyMirror(mirrorPrefix, plan.installer.url),
        signature: signatureText.trim(),
      },
    },
  }
}

/** 取体积最小的资产，用作镜像测速靶子 */
export function smallestAsset(release: ReleaseInfo): ReleaseAsset | null {
  const sized = release.assets.filter((asset) => asset.size > 0)
  if (sized.length === 0) return release.assets[0] ?? null
  return sized.reduce((smallest, asset) => (asset.size < smallest.size ? asset : smallest))
}

/** 把字节数格式化成人能看的体积 */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '-'
  const mb = bytes / 1024 / 1024
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** 发布说明里夹着 CI 生成的下载表格，展示前剔掉 */
export function stripDownloadTable(notes: string): string {
  return notes
    .replace(/<!--\s*downloads:start\s*-->[\s\S]*?<!--\s*downloads:end\s*-->/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
