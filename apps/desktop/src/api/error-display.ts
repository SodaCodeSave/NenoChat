import { ApiError } from './http'

/** 服务端未注册路由时的文案前缀，命中后对用户隐藏技术细节 */
const NOT_FOUND_PREFIX = '接口不存在'

/** 未注册路由对外统一提示 */
const OUTDATED_SERVER_TEXT = '服务器版本过低，暂不支持此功能'

/** 没有可用错误文案时的兜底 */
const DEFAULT_FALLBACK = '操作失败，请稍后重试'

export interface DisplayError {
  /** 界面上展示给用户看的文案 */
  text: string
  /** 点击复制按钮写入剪贴板的完整技术信息 */
  detail: string
}

interface ErrorLike {
  code?: unknown
  status?: unknown
  message?: unknown
  details?: unknown
}

/** 从任意异常里提取机器可读字段，兼容 ApiError、普通 Error、WS 错误对象与纯字符串 */
function parseError(error: unknown): { message: string; like: ErrorLike | null } {
  if (typeof error === 'string') return { message: error.trim(), like: null }
  const like = error !== null && typeof error === 'object' ? (error as ErrorLike) : null
  const raw =
    typeof like?.message === 'string' && like.message.trim()
      ? like.message
      : error instanceof Error && error.message.trim()
        ? error.message
        : ''
  return { message: raw.trim(), like }
}

function stringifyDetails(details: unknown): string | null {
  if (details === undefined || details === null) return null
  if (typeof details === 'string') return details
  try {
    return JSON.stringify(details, null, 2)
  } catch {
    return String(details)
  }
}

/**
 * 把任意异常拆成「给用户看的文案」与「可复制的技术详情」。
 * 服务端 404 分两种：路由不存在（接口不存在: ...）与业务资源不存在（用户不存在等），
 * 只有前者提示版本过低，后者照常展示原文。
 */
export function describeError(error: unknown, fallback?: string): DisplayError {
  const { message, like } = parseError(error)
  const text = message.startsWith(NOT_FOUND_PREFIX)
    ? OUTDATED_SERVER_TEXT
    : message || fallback || DEFAULT_FALLBACK

  const code = typeof like?.code === 'string' ? like.code : ''
  const rawStatus = like?.status
  const status = typeof rawStatus === 'number' || typeof rawStatus === 'string' ? rawStatus : ''
  const details = stringifyDetails(
    like?.details ?? (error instanceof ApiError ? error.details : undefined),
  )

  const detailLines = [
    code ? `code: ${code}` : '',
    status !== '' ? `status: ${status}` : '',
    message ? `message: ${message}` : '',
    details ? `details: ${details}` : '',
  ].filter(Boolean)

  return { text, detail: detailLines.length ? detailLines.join('\n') : text }
}

/** 只取友好文案，供 toast / 字符串插值场景复用 */
export function errorText(error: unknown, fallback?: string): string {
  return describeError(error, fallback).text
}

/** 判断异常是否为「接口不存在」（路由未注册） */
export function isMissingEndpointError(error: unknown): boolean {
  return parseError(error).message.startsWith(NOT_FOUND_PREFIX)
}

/** 复制文本到剪贴板；无权限或不支持时返回 false，调用方据此决定是否给反馈 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
