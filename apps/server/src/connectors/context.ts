import { isHostAllowed, type ConnectorManifest } from '@nenochat/shared'
import { ConnectorRequestError, readBodyLimited } from './http'

/** 外部连接器实现违反契约时抛出的错误，文案面向插件作者 */
export class ConnectorPluginError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConnectorPluginError'
  }
}

export interface PluginResponse {
  ok: boolean
  status: number
  headers: Record<string, string>
  text: () => Promise<string>
  json: <T = unknown>() => Promise<T>
}

export interface PluginFetchInit {
  method?: string
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  maxBytes?: number
}

/**
 * 交给外部连接器模块的上下文。
 *
 * 这是「约定」而不是「沙箱」：进程内模块本来就能拿到 Node 原生能力，
 * 真正的边界是服务端开关 + 管理员授权 + 网络权限校验，规范文档里已明确说明。
 */
export interface PluginContext {
  plugin: { id: string; version: string }
  /** 已按清单补齐默认值的配置，只读 */
  config: Readonly<Record<string, unknown>>
  /** 读取凭据明文；未声明的键一律返回 null */
  secret: (key: string) => string | null
  /** 受权限与限额约束的 HTTP 请求 */
  fetch: (url: string, init?: PluginFetchInit) => Promise<PluginResponse>
  log: (level: 'debug' | 'info' | 'warn' | 'error', message: string) => void
}

export interface PluginContextOptions {
  manifest: ConnectorManifest
  config: Record<string, unknown>
  secret: Record<string, string>
  logger: (level: string, message: string) => void
}

const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024

export function createPluginContext(options: PluginContextOptions): PluginContext {
  const { manifest } = options
  const networkRules = manifest.permissions.network ?? []
  const declaredSecrets = new Set(manifest.secrets.map((field) => field.key))
  const maxTimeout = manifest.limits?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxBytes = manifest.limits?.maxResponseBytes ?? DEFAULT_MAX_BYTES

  const fetchGuarded = async (rawUrl: string, init: PluginFetchInit = {}): Promise<PluginResponse> => {
    let url: URL
    try {
      url = new URL(rawUrl)
    } catch {
      throw new ConnectorPluginError(`请求地址不合法：${rawUrl}`)
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new ConnectorPluginError('只允许 http/https 请求')
    }
    if (!isHostAllowed(url.hostname, networkRules)) {
      throw new ConnectorPluginError(
        `没有访问 ${url.hostname} 的网络权限，请在清单 permissions.network 里声明`,
      )
    }

    const timeoutMs = Math.min(maxTimeout, Math.max(1000, init.timeoutMs ?? maxTimeout))
    const limit = Math.min(maxBytes, Math.max(1024, init.maxBytes ?? maxBytes))
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)

    let response: Response
    try {
      response = await fetch(url, {
        method: init.method,
        headers: init.headers,
        body: init.body,
        signal: controller.signal,
      })
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') {
        throw new ConnectorRequestError('请求超时')
      }
      throw new ConnectorRequestError('无法连接到上游服务')
    } finally {
      clearTimeout(timer)
    }

    const headers: Record<string, string> = {}
    response.headers.forEach((value, key) => {
      headers[key] = value
    })

    return {
      ok: response.ok,
      status: response.status,
      headers,
      text: () => readBodyLimited(response, limit),
      json: async <T = unknown>(): Promise<T> => {
        const text = await readBodyLimited(response, limit)
        try {
          return JSON.parse(text) as T
        } catch {
          throw new ConnectorRequestError('上游返回了无法解析的 JSON')
        }
      },
    }
  }

  return {
    plugin: { id: manifest.id, version: manifest.version },
    config: Object.freeze({ ...options.config }),
    secret: (key) => {
      if (!declaredSecrets.has(key)) return null
      const value = options.secret[key]
      return value && value.length > 0 ? value : null
    },
    fetch: fetchGuarded,
    log: (level, message) => {
      const safeLevel = level === 'warn' || level === 'error' || level === 'debug' ? level : 'info'
      options.logger(safeLevel, String(message).slice(0, 500))
    },
  }
}

/** 外部模块的实现契约，入口 default 导出必须满足 */
export interface PluginModule {
  test?: (ctx: PluginContext) => Promise<{ ok?: boolean; message?: string } | boolean | void> | { ok?: boolean; message?: string } | boolean | void
  callTool?: (
    ctx: PluginContext,
    input: { name: string; args: Record<string, unknown> },
  ) => Promise<string> | string
  keyword?: (
    ctx: PluginContext,
    input: { text: string },
  ) => Promise<{ context?: string; fetchContext?: string; detail?: string; kind?: string } | string | null> | {
    context?: string
    fetchContext?: string
    detail?: string
    kind?: string
  } | string | null
  dispose?: () => void | Promise<void>
}

/** 校验入口模块形状，缺什么直接说清楚 */
export function assertPluginModule(input: unknown, needs: { tools: boolean; keyword: boolean }): PluginModule {
  if (!input || typeof input !== 'object') {
    throw new ConnectorPluginError('入口模块必须 default 导出一个对象')
  }
  const module = input as Record<string, unknown>
  if (needs.tools && typeof module.callTool !== 'function') {
    throw new ConnectorPluginError('清单声明了工具，但入口模块没有导出 callTool')
  }
  if (needs.keyword && typeof module.keyword !== 'function') {
    throw new ConnectorPluginError('清单声明了关键词模式，但入口模块没有导出 keyword')
  }
  if (module.callTool !== undefined && typeof module.callTool !== 'function') {
    throw new ConnectorPluginError('callTool 必须是函数')
  }
  if (module.keyword !== undefined && typeof module.keyword !== 'function') {
    throw new ConnectorPluginError('keyword 必须是函数')
  }
  if (module.test !== undefined && typeof module.test !== 'function') {
    throw new ConnectorPluginError('test 必须是函数')
  }
  if (module.dispose !== undefined && typeof module.dispose !== 'function') {
    throw new ConnectorPluginError('dispose 必须是函数')
  }
  return module as PluginModule
}
