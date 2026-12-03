/** 上游请求失败：错误文案直接给用户看，措辞保持可读 */
export class ConnectorRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConnectorRequestError'
  }
}

export interface FetchJsonInit {
  method?: string
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  maxBytes?: number
}

/** 按上限读响应体，超限立即取消，避免被超大响应拖住内存 */
export async function readBodyLimited(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (declared > maxBytes) throw new ConnectorRequestError('上游响应过大')

  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let received = 0
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    received += value.byteLength
    if (received > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new ConnectorRequestError('上游响应过大')
    }
    text += decoder.decode(value, { stream: true })
  }
  text += decoder.decode()
  return text
}

export function extractErrorMessage(payload: object): string {
  const record = payload as Record<string, unknown>
  const nested = record.error
  if (nested && typeof nested === 'object') {
    const message = (nested as Record<string, unknown>).message
    if (typeof message === 'string') return message.slice(0, 160)
  }
  if (typeof record.message === 'string' && record.message && record.message !== 'OK') {
    return record.message.slice(0, 160)
  }
  return ''
}

/** 带超时与响应体上限的 JSON 请求，错误信息直接给用户看 */
export async function fetchConnectorJson<T>(url: string, init: FetchJsonInit = {}): Promise<T> {
  const { timeoutMs = 15_000, maxBytes = 2 * 1024 * 1024, method, headers, body } = init
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  let response: Response
  let text: string
  try {
    response = await fetch(url, {
      method,
      headers,
      body,
      signal: controller.signal,
    })
    text = await readBodyLimited(response, maxBytes)
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') {
      throw new ConnectorRequestError('连接超时，请检查网络或稍后重试')
    }
    if (e instanceof ConnectorRequestError) throw e
    throw new ConnectorRequestError('无法连接到上游服务，请检查地址与网络')
  } finally {
    clearTimeout(timer)
  }

  let payload: unknown = null
  try {
    payload = text ? (JSON.parse(text) as unknown) : null
  } catch {
    payload = null
  }

  if (!response.ok) {
    const message = payload && typeof payload === 'object' ? extractErrorMessage(payload) : ''
    throw new ConnectorRequestError(
      message ? `上游返回 ${response.status}：${message}` : `上游返回 ${response.status}`,
    )
  }
  if (payload === null) throw new ConnectorRequestError('上游返回了无法解析的内容')
  return payload as T
}
