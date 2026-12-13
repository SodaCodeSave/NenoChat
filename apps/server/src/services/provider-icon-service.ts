import type { DB } from '../db'
import { readBodyLimited } from '../connectors/http'
import { allowPrivateAiEndpoint } from '../env'
import { assertPublicUrl } from '../util/ssrf'
import { err } from '../util/errors'
import { IMAGE_MIME, saveUpload, sniffMime } from './file-service'

/** 抓图标的超时与体积上限，避免被慢站或超大响应拖住 */
const FETCH_TIMEOUT_MS = 8_000
const MAX_ICON_BYTES = 2 * 1024 * 1024
const MAX_HTML_BYTES = 512 * 1024

interface IconResponse {
  buffer: Buffer
  mime: string
}

/**
 * 带超时、体积上限与逐跳 SSRF 校验的 GET。
 * 重定向手动跟：assertPublicUrl 只校验当跳，自动跟随会让检查形同虚设。
 */
async function fetchLimited(url: string, maxBytes: number): Promise<IconResponse> {
  let current = url
  for (let hop = 0; hop < 5; hop += 1) {
    await assertPublicUrl(current, { allowPrivate: allowPrivateAiEndpoint })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
    try {
      const response = await fetch(current, {
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'user-agent': 'NenoChat/1.0 (+provider-icon)' },
      })
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        if (!location) throw new Error('重定向缺少地址')
        current = new URL(location, current).toString()
        continue
      }
      if (!response.ok) throw new Error(`站点返回 ${response.status}`)

      const declared = Number(response.headers.get('content-length') ?? '0')
      if (declared > maxBytes) throw new Error('图标文件过大')

      const buffer = Buffer.from(await response.arrayBuffer())
      if (buffer.length > maxBytes) throw new Error('图标文件过大')
      const mime = sniffMime(buffer)
      if (!mime || !IMAGE_MIME.has(mime)) throw new Error('站点返回的不是可识别的图片')
      return { buffer, mime }
    } finally {
      clearTimeout(timer)
    }
  }
  throw new Error('图标地址重定向次数过多')
}

/** 从首页 HTML 里提取 link 标签声明的图标地址 */
function iconHrefCandidates(html: string, origin: string): string[] {
  const found: string[] = []
  const linkPattern = /<link\b[^>]*>/gi
  for (const match of html.matchAll(linkPattern)) {
    const tag = match[0]
    const rel = tag.match(/rel\s*=\s*["']([^"']*)["']/i)?.[1] ?? tag.match(/rel\s*=\s*(\S+)/i)?.[1] ?? ''
    if (!/\bicon\b/i.test(rel)) continue
    const href = tag.match(/href\s*=\s*["']([^"']+)["']/i)?.[1] ?? tag.match(/href\s*=\s*(\S+)/i)?.[1]
    if (!href) continue
    try {
      const url = new URL(href, origin)
      if (url.protocol === 'http:' || url.protocol === 'https:') found.push(url.toString())
    } catch {
      /* 忽略写错的 href */
    }
  }
  return found.slice(0, 6)
}

/**
 * 按服务商 Base URL 抓站点图标，落进附件表并返回相对地址。
 * 先试首页声明的 icon，再退回域名根下的 favicon.ico。
 */
export async function fetchProviderFavicon(db: DB, userId: string, rawBaseUrl: string): Promise<{ url: string }> {
  let origin: string
  try {
    const parsed = new URL(rawBaseUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error()
    origin = parsed.origin
  } catch {
    throw err.validation('Base URL 不合法，无法抓取图标')
  }
  await assertPublicUrl(origin, { allowPrivate: allowPrivateAiEndpoint })

  const candidates: string[] = [`${origin}/favicon.ico`]
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
    try {
      const response = await fetch(origin, {
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'user-agent': 'NenoChat/1.0 (+provider-icon)' },
      })
      if (response.ok) {
        const html = await readBodyLimited(response, MAX_HTML_BYTES)
        candidates.unshift(...iconHrefCandidates(html, origin))
      }
    } finally {
      clearTimeout(timer)
    }
  } catch {
    /* 首页拿不到不影响直接试 favicon.ico */
  }

  let lastMessage = '没有找到可用的图标'
  for (const candidate of [...new Set(candidates)]) {
    try {
      const { buffer, mime } = await fetchLimited(candidate, MAX_ICON_BYTES)
      const attachment = await saveUpload(db, {
        userId,
        buffer,
        filename: `favicon${IMAGE_MIME.get(mime) ?? ''}`,
        mime,
        kind: 'file',
      })
      return { url: attachment.url }
    } catch (e) {
      lastMessage = e instanceof Error ? e.message : '抓取图标失败'
    }
  }
  throw err.validation(lastMessage)
}
