import { ApiErrorCode } from '@nenochat/shared'
import { ApiError } from './http'

/** 上游状态码对应的用户可读解释 */
const UPSTREAM_EXPLANATIONS: Record<number, string> = {
  400: '请求参数有误，请检查模型配置或消息内容',
  401: '认证失败，API Key 可能无效、已过期或填写错误',
  403: '没有权限，API Key 权限不足或该模型未开通',
  404: '接口或模型不存在，请检查服务商地址与模型名称',
  408: '请求超时，上游响应太慢，请稍后重试',
  409: '请求冲突，请稍后重试',
  413: '内容过大，请减少消息长度或附件体积',
  425: '上游要求重试，请稍后再试',
  429: '请求过于频繁，已触发限流或额度用尽，请稍后重试或更换 API Key',
  500: '上游服务内部错误，请稍后重试',
  502: '上游网关异常，请稍后重试',
  503: '上游服务暂不可用，请稍后重试',
  504: '上游网关超时，请稍后重试',
}

/** 上游报错但没拿到具体状态码时的通用解释 */
const UPSTREAM_GENERIC = '上游服务返回异常，请稍后重试或更换模型'

/** 取上游状态码的用户可读解释 */
export function explainUpstreamStatus(status: number): string | null {
  return UPSTREAM_EXPLANATIONS[status] ?? null
}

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
  upstreamStatus?: unknown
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

/** 把结构化字段里的状态码转成数字，只认三位 HTTP 码 */
function toStatus(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) return value
  if (typeof value === 'string' && /^\d{3}$/.test(value)) return Number(value)
  return null
}

/** 优先读显式字段，再从「上游返回 401」这类文案兜底提取，兼容旧服务端 */
function upstreamStatusOf(message: string, like: ErrorLike | null): number | null {
  const explicit = toStatus(like?.upstreamStatus)
  if (explicit !== null) return explicit
  const matched = /上游返回\s*(\d{3})/.exec(message)
  return matched ? Number(matched[1]) : null
}

/**
 * 把任意异常拆成「给用户看的文案」与「可复制的技术详情」。
 * 服务端 404 分两种：路由不存在（接口不存在: ...）与业务资源不存在（用户不存在等），
 * 只有前者提示版本过低，后者照常展示原文。
 */
export function describeError(error: unknown, fallback?: string): DisplayError {
  const { message, like } = parseError(error)
  const code = typeof like?.code === 'string' ? like.code : ''
  const upstreamStatus = upstreamStatusOf(message, like)
  const explanation =
    upstreamStatus !== null
      ? explainUpstreamStatus(upstreamStatus)
      : code === ApiErrorCode.UPSTREAM_AI_ERROR
        ? UPSTREAM_GENERIC
        : null

  const baseText = message.startsWith(NOT_FOUND_PREFIX)
    ? OUTDATED_SERVER_TEXT
    : message || fallback || DEFAULT_FALLBACK
  const text = explanation && message ? `${baseText}：${explanation}` : baseText

  const rawStatus = like?.status
  const status = typeof rawStatus === 'number' || typeof rawStatus === 'string' ? rawStatus : ''
  const details = stringifyDetails(
    like?.details ?? (error instanceof ApiError ? error.details : undefined),
  )

  const detailLines = [
    code ? `code: ${code}` : '',
    status !== '' ? `status: ${status}` : '',
    upstreamStatus !== null ? `upstreamStatus: ${upstreamStatus}` : '',
    message ? `message: ${message}` : '',
    details ? `details: ${details}` : '',
    explanation ? `explanation: ${explanation}` : '',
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
