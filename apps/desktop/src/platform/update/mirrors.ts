/**
 * 更新源（GitHub 镜像）配置：内置预设、自定义前缀、URL 拼接与探测排序。
 * 全部是纯逻辑，持久化只依赖 localStorage，方便单测。
 */

/** auto 自动测速择优；fixed 固定使用选中镜像；direct 只走 GitHub 直连 */
export type MirrorMode = 'auto' | 'fixed' | 'direct'

export interface MirrorPreset {
  id: string
  label: string
  /** 拼接前缀，统一以 / 结尾 */
  prefix: string
}

export interface UpdateSourceConfig {
  mode: MirrorMode
  /** fixed 模式选中的前缀 */
  selected: string
  /** 用户自定义的前缀，排在预设之前参与测速 */
  custom: string[]
}

/** localStorage 键，与其它本地配置隔离 */
export const SOURCE_KEY = 'nenochat.update.source'

/** 直连用空前缀表示，拼接时原样返回 */
export const DIRECT_PREFIX = ''

/**
 * 内置镜像。GitHub 加速前缀本身会失效，用户可在设置里增删；
 * 顺序只影响同等延迟下的展示次序，不参与优先级判定。
 */
export const BUILTIN_MIRRORS: MirrorPreset[] = [
  { id: 'gh-proxy', label: 'gh-proxy.com', prefix: 'https://gh-proxy.com/' },
  { id: 'ghfast', label: 'ghfast.top', prefix: 'https://ghfast.top/' },
  { id: 'ghproxy-net', label: 'ghproxy.net', prefix: 'https://ghproxy.net/' },
  { id: 'gh-llkk', label: 'gh.llkk.cc', prefix: 'https://gh.llkk.cc/' },
]

export const DEFAULT_SOURCE_CONFIG: UpdateSourceConfig = {
  mode: 'auto',
  selected: BUILTIN_MIRRORS[0].prefix,
  custom: [],
}

/**
 * 已知会转发 api.github.com 的镜像。大多少镜像只放行 github.com 与 raw 域，
 * 对 api 域直接 403，所以版本检测失败时优先试这几个。
 */
export const API_CAPABLE_PREFIXES = ['https://gh-proxy.com/']

/** 检测通道的候选顺序：能转发 api 的镜像在前，其余补齐，直连不参与 */
export function apiCandidates(config: UpdateSourceConfig): string[] {
  const available = mirrorCandidates(config).filter(Boolean)
  const capable = available.filter((prefix) => API_CAPABLE_PREFIXES.includes(prefix))
  return [...new Set([...capable, ...available])]
}

/**
 * 把用户输入整理成合法前缀：去掉空白，缺协议时补 https，
 * 保证以 / 结尾，末尾多余斜杠合并成一个。
 */
export function normalizePrefix(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) return ''
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  return `${withScheme.replace(/\/+$/, '')}/`
}

/** 前缀是否只用了 https/http，其它协议一律视为非法输入 */
export function isUsablePrefix(prefix: string): boolean {
  return /^https?:\/\/[^/\s]+\//i.test(prefix)
}

/**
 * 把原始 GitHub 地址挂到镜像前缀后面。已经是该前缀开头的地址不重复拼接，
 * 直连（空前缀）原样返回。
 */
export function applyMirror(prefix: string, url: string): string {
  if (!prefix) return url
  if (url.startsWith(prefix)) return url
  return `${prefix}${url}`
}

/** 合并自定义前缀与内置预设，去重后返回全部可测速的前缀 */
export function allPrefixes(config: UpdateSourceConfig): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of [...config.custom, ...BUILTIN_MIRRORS.map((m) => m.prefix)]) {
    const prefix = normalizePrefix(raw)
    if (!prefix || seen.has(prefix) || !isUsablePrefix(prefix)) continue
    seen.add(prefix)
    result.push(prefix)
  }
  return result
}

/**
 * 本次检查要依次尝试的前缀。直连永远排在最后作为兜底，
 * 否则用户配的镜像全挂时更新会直接失败。
 */
export function mirrorCandidates(config: UpdateSourceConfig, ranked: string[] = []): string[] {
  if (config.mode === 'direct') return [DIRECT_PREFIX]

  if (config.mode === 'fixed') {
    const fixed = normalizePrefix(config.selected)
    return fixed && isUsablePrefix(fixed) ? [fixed, DIRECT_PREFIX] : [DIRECT_PREFIX]
  }

  const available = allPrefixes(config)
  // ranked 是测速结果：只保留仍然存在的项，其余按原顺序补齐后追加直连
  const ordered = ranked.filter((prefix) => available.includes(prefix))
  for (const prefix of available) {
    if (!ordered.includes(prefix)) ordered.push(prefix)
  }
  ordered.push(DIRECT_PREFIX)
  return ordered
}

export interface ProbeResult {
  prefix: string
  /** 毫秒；探测失败为 null */
  ms: number | null
}

/** 探测结果按延迟升序，失败的项排到最后但仍保留（可能有镜像只是拒绝 HEAD） */
export function sortProbes(results: ProbeResult[]): ProbeResult[] {
  return [...results].sort((a, b) => {
    if (a.ms === null && b.ms === null) return 0
    if (a.ms === null) return 1
    if (b.ms === null) return -1
    return a.ms - b.ms
  })
}

/** 过滤出探测成功的延迟列表，供 UI 展示「当前最快」 */
export function bestProbe(results: ProbeResult[]): ProbeResult | null {
  const sorted = sortProbes(results).filter((item) => item.ms !== null)
  return sorted[0] ?? null
}

/** 把任意来源的对象整理成合法配置，字段缺失或类型不对时回落到默认值 */
export function resolveConfig(raw: unknown): UpdateSourceConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SOURCE_CONFIG }
  const value = raw as Partial<UpdateSourceConfig>
  const mode: MirrorMode =
    value.mode === 'fixed' || value.mode === 'direct' || value.mode === 'auto'
      ? value.mode
      : DEFAULT_SOURCE_CONFIG.mode
  const custom = Array.isArray(value.custom)
    ? value.custom
        .filter((item): item is string => typeof item === 'string')
        .map(normalizePrefix)
        .filter((prefix) => prefix && isUsablePrefix(prefix))
    : []
  const selected = typeof value.selected === 'string' ? normalizePrefix(value.selected) : ''
  return {
    mode,
    selected: selected && isUsablePrefix(selected) ? selected : DEFAULT_SOURCE_CONFIG.selected,
    custom: [...new Set(custom)],
  }
}

/** 读取配置，解析失败或不存在时返回默认值 */
export function loadSourceConfig(): UpdateSourceConfig {
  try {
    const raw = localStorage.getItem(SOURCE_KEY)
    if (!raw) return { ...DEFAULT_SOURCE_CONFIG }
    return resolveConfig(JSON.parse(raw))
  } catch {
    return { ...DEFAULT_SOURCE_CONFIG }
  }
}

/** 写入配置，存储不可用（隐私模式等）时静默忽略 */
export function saveSourceConfig(config: UpdateSourceConfig): void {
  try {
    localStorage.setItem(SOURCE_KEY, JSON.stringify(config))
  } catch {
    // 存不了就用本次会话内的值，下次启动回默认
  }
}
