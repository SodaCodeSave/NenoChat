import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { unzipSync } from 'fflate'
import {
  CONNECTOR_ENTRY_FILES,
  CONNECTOR_MANIFEST_FILE,
  connectorToolName,
  toChatToolDefs,
  type ConnectorConfig,
  type ConnectorManifest,
  type ConnectorPluginImportInput,
  type ConnectorPluginView,
} from '@nenochat/shared'
import { all, one, run, dataDir, type DB } from '../db'
import { now } from '../util/clock'
import { err } from '../util/errors'
import { getExternalConnectorsEnabled } from '../services/server-settings-service'
import { assertPluginModule, createPluginContext, ConnectorPluginError, type PluginModule } from './context'
import { ConnectorRequestError } from './http'
import { parseManifest } from './manifest'
import { getRuntime, registerRuntime, unregisterRuntime, listRuntimes } from './registry'
import type { ConnectorRuntime, KeywordContribution } from './types'

/**
 * 外部连接器的安装、加载与卸载。
 *
 * 磁盘是清单的唯一真相：<DATA_DIR>/connectors/<id>/ 下放 connector.json 与入口模块，
 * 数据库里的 connector_plugins 只是索引（列目录、记录上次失败原因）。
 * 任何单个插件加载失败都不影响服务启动，也不会影响其他插件。
 */

const PLUGIN_DIR_NAME = 'connectors'
const MAX_PACKAGE_BYTES = 2 * 1024 * 1024
const MAX_FILES = 40
const MAX_ICON_BYTES = 128 * 1024
const TOOL_RESULT_LIMIT = 12_000

export interface InstalledPluginRow {
  id: string
  name: string
  version: string
  api_version: number
  entry: string
  enabled: number
  installed_at: number
  updated_at: number
  last_error: string | null
}

export function pluginsDir(): string {
  return path.join(dataDir(), PLUGIN_DIR_NAME)
}

function pluginDirOf(id: string): string {
  return path.join(pluginsDir(), id)
}

/* ------------------------------ 索引表 ------------------------------ */

async function listRows(db: DB): Promise<InstalledPluginRow[]> {
  return all<InstalledPluginRow>(db, 'SELECT * FROM connector_plugins ORDER BY installed_at')
}

async function findRow(db: DB, id: string): Promise<InstalledPluginRow | undefined> {
  return one<InstalledPluginRow>(db, 'SELECT * FROM connector_plugins WHERE id = ?', [id])
}

async function upsertRow(db: DB, manifest: ConnectorManifest, entry: string): Promise<void> {
  const ts = now()
  await run(
    db,
    `INSERT INTO connector_plugins (id, name, version, api_version, entry, enabled, installed_at, updated_at, last_error)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, NULL)
     ON CONFLICT (id) DO UPDATE SET
       name = EXCLUDED.name,
       version = EXCLUDED.version,
       api_version = EXCLUDED.api_version,
       entry = EXCLUDED.entry,
       updated_at = EXCLUDED.updated_at,
       last_error = NULL`,
    [manifest.id, manifest.name, manifest.version, manifest.apiVersion, entry, ts, ts],
  )
}

async function recordFailure(db: DB, id: string, message: string): Promise<void> {
  await run(db, 'UPDATE connector_plugins SET last_error = ?, updated_at = ? WHERE id = ?', [
    message.slice(0, 300),
    now(),
    id,
  ])
}

/* ------------------------------ 视图 ------------------------------ */

const iconCache = new Map<string, string>()

function resolveIcon(manifest: ConnectorManifest): string | null {
  const icon = manifest.icon
  if (!icon) return null
  if (icon.startsWith('data:image/')) return icon
  const cached = iconCache.get(manifest.id)
  if (cached) return cached
  const file = path.join(pluginDirOf(manifest.id), icon)
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > MAX_ICON_BYTES) return null
    const ext = path.extname(file).toLowerCase()
    const mime =
      ext === '.svg'
        ? 'image/svg+xml'
        : ext === '.png'
          ? 'image/png'
          : ext === '.jpg' || ext === '.jpeg'
            ? 'image/jpeg'
            : ext === '.webp'
              ? 'image/webp'
              : null
    if (!mime) return null
    const data = fs.readFileSync(file).toString('base64')
    const uri = `data:${mime};base64,${data}`
    iconCache.set(manifest.id, uri)
    return uri
  } catch {
    return null
  }
}

function toView(runtime: ConnectorRuntime): ConnectorPluginView {
  const { manifest } = runtime
  const builtin = runtime.kind === 'builtin'
  return {
    id: runtime.id,
    name: manifest.name,
    version: manifest.version,
    apiVersion: manifest.apiVersion,
    kind: runtime.kind,
    description: manifest.description ?? '',
    author: manifest.author ?? null,
    homepage: manifest.homepage ?? null,
    // 内置插件的图标在客户端内置资源里，这里只回传外部插件的图标
    icon: builtin ? null : resolveIcon(manifest),
    modes: manifest.modes,
    config: manifest.config,
    secrets: manifest.secrets,
    tools: manifest.tools.map((tool) => ({ name: tool.name, description: tool.description })),
    permissions: {
      network: manifest.permissions.network ?? [],
      readMessage: manifest.permissions.readMessage === true,
    },
    status: runtime.status,
    statusMessage: runtime.statusMessage,
    installedAt: runtime.installedAt,
  }
}

/* ------------------------------ 配置规范化 ------------------------------ */

function coerceField(field: ConnectorManifest['config'][number], value: unknown): unknown {
  if (value === undefined || value === null) return field.default ?? null
  switch (field.type) {
    case 'number': {
      const num = typeof value === 'number' ? value : Number(value)
      if (!Number.isFinite(num)) return field.default ?? null
      const min = field.min ?? Number.NEGATIVE_INFINITY
      const max = field.max ?? Number.POSITIVE_INFINITY
      return Math.min(max, Math.max(min, num))
    }
    case 'boolean':
      return value === true || value === 'true'
    case 'enum': {
      const text = String(value)
      const hit = field.options?.find((option) => option.value === text)
      return hit ? hit.value : (field.default ?? field.options?.[0]?.value ?? null)
    }
    case 'url': {
      const text = String(value).trim().slice(0, field.maxLength ?? 512)
      if (!text) return field.default ?? null
      try {
        const url = new URL(text)
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return field.default ?? null
        return text
      } catch {
        return field.default ?? null
      }
    }
    default: {
      const text = String(value).trim().slice(0, field.maxLength ?? 1024)
      return text.length > 0 ? text : (field.default ?? null)
    }
  }
}

function normalizeExternalConfig(
  manifest: ConnectorManifest,
  raw: ConnectorConfig | undefined,
  base: ConnectorConfig | undefined,
): ConnectorConfig {
  const merged: ConnectorConfig = {}
  const mode = raw?.mode ?? base?.mode
  if (manifest.modes.length === 1) merged.mode = manifest.modes[0]
  else merged.mode = mode === 'keyword' ? 'keyword' : 'tool'
  for (const field of manifest.config) {
    const value = raw && field.key in raw ? raw[field.key] : base?.[field.key]
    merged[field.key] = coerceField(field, value)
  }
  return merged
}

/* ------------------------------ 运行时构造 ------------------------------ */

function buildExternalRuntime(
  manifest: ConnectorManifest,
  module: PluginModule,
  entry: string,
  installedAt: number | null,
): ConnectorRuntime {
  const namespacedTools = manifest.tools.map((tool) => connectorToolName(manifest.id, tool.name))
  const toolMap = new Map<string, string>()
  const toolLabels: Record<string, string> = {}
  manifest.tools.forEach((tool, index) => {
    toolMap.set(namespacedTools[index]!, tool.name)
    toolLabels[namespacedTools[index]!] = tool.description.slice(0, 24)
  })

  return {
    id: manifest.id,
    kind: 'external',
    manifest,
    status: 'ready',
    statusMessage: null,
    installedAt,
    toolDefs: toChatToolDefs(manifest.id, manifest.tools, true),
    toolMap,
    toolLabels,
    toolOrder: 1000,
    keywordPriority: manifest.keyword?.priority ?? 500,
    normalizeConfig: (raw, base) => normalizeExternalConfig(manifest, raw, base),
    validateSecrets: (next, current) => {
      for (const field of manifest.secrets) {
        if (field.required !== true) continue
        const value = next[field.key]?.trim() || current[field.key]?.trim()
        if (!value) throw err.validation(`${field.label} 不能为空`)
      }
    },
    test: async (inv) => {
      if (typeof module.test !== 'function') {
        return { ok: true, message: `连接器「${manifest.name}」已加载，未实现自检接口` }
      }
      const ctx = createPluginContext({
        manifest,
        config: inv.config,
        secret: inv.secret,
        logger: (level, message) => {
          console.warn(`[connector:${manifest.id}] ${level} ${message}`)
        },
      })
      try {
        const result = await module.test(ctx)
        if (typeof result === 'boolean') return { ok: result, message: result ? '连接正常' : '自检未通过' }
        if (result && typeof result === 'object') {
          return {
            ok: result.ok !== false,
            message: String(result.message ?? (result.ok === false ? '自检未通过' : '连接正常')),
          }
        }
        return { ok: true, message: '连接正常' }
      } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : '自检失败' }
      }
    },
    callTool: async (inv, toolName, args) => {
      const declared = toolMap.get(toolName)
      if (declared === undefined) throw new ConnectorPluginError(`没有名为「${toolName}」的工具`)
      if (typeof module.callTool !== 'function') throw new ConnectorPluginError('该连接器没有实现工具调用')
      const ctx = createPluginContext({
        manifest,
        config: inv.config,
        secret: inv.secret,
        logger: (level, message) => {
          console.warn(`[connector:${manifest.id}] ${level} ${message}`)
        },
      })
      const result = await module.callTool(ctx, { name: declared, args })
      const text = typeof result === 'string' ? result : String(result ?? '')
      return text.trim().slice(0, TOOL_RESULT_LIMIT) || '工具没有返回任何内容。'
    },
    keyword: async (inv, input): Promise<KeywordContribution | null> => {
      if (typeof module.keyword !== 'function') return null
      const ctx = createPluginContext({
        manifest,
        config: inv.config,
        secret: inv.secret,
        logger: (level, message) => {
          console.warn(`[connector:${manifest.id}] ${level} ${message}`)
        },
      })
      const raw = await module.keyword(ctx, { text: input.text })
      if (raw === null || raw === undefined) return null
      if (typeof raw === 'string') return { context: raw }
      const kind = raw.kind === 'fetch' || raw.kind === 'weather' || raw.kind === 'bilibili' ? raw.kind : 'web_search'
      return {
        context: raw.context ?? null,
        fetchContext: raw.fetchContext ?? null,
        actions: [{ kind, detail: raw.detail }],
      }
    },
    dispose: async () => {
      if (typeof module.dispose === 'function') await module.dispose()
    },
  }
}

/* ------------------------------ 加载 ------------------------------ */

interface LoadedFiles {
  files: Map<string, Uint8Array>
}

/** 规范化包内路径，拒绝绝对路径与上跳 */
function safeRelativePath(raw: string): string | null {
  const normalized = raw.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!normalized || normalized.includes('..') || normalized.startsWith('/')) return null
  if (!/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(normalized)) return null
  return normalized
}

function stripCommonPrefix(files: Map<string, Uint8Array>): Map<string, Uint8Array> {
  const names = [...files.keys()]
  if (names.length === 0) return files
  const segments = names.map((name) => name.split('/'))
  if (segments.some((parts) => parts.length < 2)) return files
  const first = segments[0]![0]!
  if (!segments.every((parts) => parts[0] === first)) return files
  const stripped = new Map<string, Uint8Array>()
  for (const [name, data] of files) stripped.set(name.slice(first.length + 1), data)
  return stripped
}

function decodePackage(base64: string): LoadedFiles {
  let buffer: Buffer
  try {
    buffer = Buffer.from(base64, 'base64')
  } catch {
    throw err.validation('导入包不是合法的 base64')
  }
  if (buffer.byteLength === 0) throw err.validation('导入包为空')
  if (buffer.byteLength > MAX_PACKAGE_BYTES) throw err.validation('导入包超过 2MB 上限')

  let unzipped: Record<string, Uint8Array>
  try {
    unzipped = unzipSync(new Uint8Array(buffer))
  } catch {
    throw err.validation('导入包不是合法的 zip 压缩文件')
  }

  const files = new Map<string, Uint8Array>()
  let total = 0
  for (const [rawName, data] of Object.entries(unzipped)) {
    if (data.byteLength === 0) continue
    const safe = safeRelativePath(rawName)
    if (!safe) continue
    total += data.byteLength
    if (total > MAX_PACKAGE_BYTES) throw err.validation('导入包解压后超过 2MB 上限')
    if (files.size >= MAX_FILES) throw err.validation(`导入包文件数超过 ${MAX_FILES} 个上限`)
    files.set(safe, data)
  }
  const stripped = stripCommonPrefix(files)
  if (stripped.size === 0) throw err.validation('导入包里没有可用文件')
  return { files: stripped }
}

async function writeFiles(dir: string, files: Map<string, Uint8Array>): Promise<void> {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  for (const [name, data] of files) {
    const target = path.join(dir, name)
    const parent = path.dirname(target)
    if (!parent.startsWith(dir)) throw err.validation(`文件路径越界：${name}`)
    fs.mkdirSync(parent, { recursive: true })
    fs.writeFileSync(target, data)
  }
}

async function importEntry(
  manifest: ConnectorManifest,
  entryFile: string,
): Promise<unknown> {
  const url = `${pathToFileURL(entryFile).href}?v=${Date.now()}`
  try {
    const ns = (await import(url)) as { default?: unknown }
    return ns.default ?? ns
  } catch (e) {
    throw new ConnectorPluginError(
      `入口模块加载失败：${e instanceof Error ? e.message : String(e)}`,
    )
  }
}

function pickEntry(files: Map<string, Uint8Array>): string | null {
  for (const name of CONNECTOR_ENTRY_FILES) {
    if (files.has(name)) return name
  }
  return null
}

async function readManifestFile(files: Map<string, Uint8Array>): Promise<{ manifest: ConnectorManifest; entry: string }> {
  const raw = files.get(CONNECTOR_MANIFEST_FILE)
  if (!raw) throw err.validation(`导入包里缺少 ${CONNECTOR_MANIFEST_FILE}`)
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(Buffer.from(raw).toString('utf8'))
  } catch {
    throw err.validation(`${CONNECTOR_MANIFEST_FILE} 不是合法的 JSON`)
  }
  let manifest: ConnectorManifest
  try {
    manifest = parseManifest(parsedJson)
  } catch (e) {
    throw err.validation(e instanceof Error ? e.message : '连接器清单不合法')
  }
  const entry = pickEntry(files)
  if (!entry) throw err.validation(`导入包里缺少入口模块（${CONNECTOR_ENTRY_FILES.join(' 或 ')}）`)
  return { manifest, entry }
}

/**
 * 从包或源码导入连接器。
 * 已存在同 id 插件时按升级处理：先卸载旧运行时，再覆盖文件。
 */
export async function importPlugin(
  db: DB,
  input: ConnectorPluginImportInput,
): Promise<ConnectorPluginView> {
  if (!(await getExternalConnectorsEnabled(db))) {
    throw err.validation('服务端已关闭外部连接器导入，请先在后台「服务器设置」里开启')
  }

  let files: Map<string, Uint8Array>
  if (input.package) {
    files = decodePackage(input.package).files
  } else {
    files = new Map()
    files.set(
      CONNECTOR_MANIFEST_FILE,
      new Uint8Array(Buffer.from(JSON.stringify(input.manifest, null, 2), 'utf8')),
    )
    files.set('index.mjs', new Uint8Array(Buffer.from(input.entry ?? '', 'utf8')))
  }

  const { manifest, entry } = await readManifestFile(files)
  if (getRuntime(manifest.id)?.kind === 'builtin') {
    throw err.validation(`「${manifest.id}」是内置连接器 id，外部插件不能占用`)
  }

  const existing = await findRow(db, manifest.id)
  const previous = unregisterRuntime(manifest.id)
  if (previous?.dispose) {
    await Promise.resolve(previous.dispose()).catch(() => undefined)
  }

  const dir = pluginDirOf(manifest.id)
  await writeFiles(dir, files)

  let module: PluginModule
  try {
    const rawModule = await importEntry(manifest, path.join(dir, entry))
    module = assertPluginModule(rawModule, {
      tools: manifest.modes.includes('tool'),
      keyword: manifest.modes.includes('keyword'),
    })
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true })
    const message = e instanceof Error ? e.message : '入口模块不合法'
    if (existing) await recordFailure(db, manifest.id, message)
    throw err.validation(message)
  }

  const runtime = buildExternalRuntime(manifest, module, entry, existing?.installed_at ?? now())
  registerRuntime(runtime)
  iconCache.delete(manifest.id)
  await upsertRow(db, manifest, entry)
  return toView(runtime)
}

/** 卸载：先摘运行时再删文件，避免请求打到半删的目录 */
export async function uninstallPlugin(db: DB, id: string): Promise<void> {
  const row = await findRow(db, id)
  if (!row) throw err.notFound('连接器插件不存在')

  const runtime = unregisterRuntime(id)
  if (runtime?.dispose) await Promise.resolve(runtime.dispose()).catch(() => undefined)
  iconCache.delete(id)

  fs.rmSync(pluginDirOf(id), { recursive: true, force: true })
  await run(db, 'DELETE FROM connector_plugins WHERE id = ?', [id])
}

/** 开关关闭时摘掉所有外部运行时，但不删文件：重新开启即可恢复 */
export async function unloadExternalRuntimes(): Promise<void> {
  for (const runtime of listRuntimes()) {
    if (runtime.kind !== 'external') continue
    unregisterRuntime(runtime.id)
    if (runtime.dispose) await Promise.resolve(runtime.dispose()).catch(() => undefined)
  }
}

export interface LoadPluginsResult {
  loaded: number
  failed: number
  skipped: boolean
}

/**
 * 启动时加载已安装插件。
 * 开关关闭时只卸载、不加载；单个插件失败只记录 last_error，不影响其他插件。
 */
export async function loadExternalPlugins(db: DB): Promise<LoadPluginsResult> {
  await unloadExternalRuntimes()
  if (!(await getExternalConnectorsEnabled(db))) {
    return { loaded: 0, failed: 0, skipped: true }
  }

  fs.mkdirSync(pluginsDir(), { recursive: true })
  const rows = await listRows(db)
  let loaded = 0
  let failed = 0

  for (const row of rows) {
    if (row.enabled !== 1) continue
    try {
      const dir = pluginDirOf(row.id)
      const manifestRaw = fs.readFileSync(path.join(dir, CONNECTOR_MANIFEST_FILE), 'utf8')
      const manifest = parseManifest(JSON.parse(manifestRaw))
      if (manifest.id !== row.id) {
        throw new ConnectorPluginError(`清单 id 与目录不一致：${manifest.id} ≠ ${row.id}`)
      }
      const entryFile = path.join(dir, row.entry)
      if (!fs.existsSync(entryFile)) {
        throw new ConnectorPluginError(`入口文件缺失：${row.entry}`)
      }
      const rawModule = await importEntry(manifest, entryFile)
      const module = assertPluginModule(rawModule, {
        tools: manifest.modes.includes('tool'),
        keyword: manifest.modes.includes('keyword'),
      })
      registerRuntime(buildExternalRuntime(manifest, module, row.entry, row.installed_at))
      loaded += 1
    } catch (e) {
      failed += 1
      const message = e instanceof Error ? e.message : '加载失败'
      await recordFailure(db, row.id, message)
      console.warn(`[connector] 插件 ${row.id} 加载失败：${message}`)
    }
  }

  return { loaded, failed, skipped: false }
}

/** 插件清单：内置 + 已安装的外部插件；外部插件未加载时按索引表补一条失败记录 */
export async function listPluginViews(db: DB): Promise<ConnectorPluginView[]> {
  const views: ConnectorPluginView[] = listRuntimes()
    .filter((runtime) => runtime.kind === 'builtin')
    .map((runtime) => toView(runtime))

  const enabled = await getExternalConnectorsEnabled(db)
  const rows = await listRows(db)
  for (const row of rows) {
    const runtime = getRuntime(row.id)
    if (runtime && runtime.kind === 'external') {
      views.push(toView(runtime))
      continue
    }
    const message = !enabled
      ? '服务端已关闭外部连接器，插件未加载'
      : (row.last_error ?? '插件未加载')
    views.push({
      id: row.id,
      name: row.name,
      version: row.version,
      apiVersion: row.api_version,
      kind: 'external',
      description: '',
      author: null,
      homepage: null,
      icon: null,
      modes: ['tool'],
      config: [],
      secrets: [],
      tools: [],
      permissions: { network: [], readMessage: false },
      status: 'disabled',
      statusMessage: message,
      installedAt: row.installed_at,
    })
  }
  return views
}

/** 供错误文案复用：把底层异常翻成一句人话 */
export function describeConnectorError(e: unknown): string {
  if (e instanceof ConnectorRequestError || e instanceof ConnectorPluginError) return e.message
  return e instanceof Error ? e.message : '连接器执行失败'
}
