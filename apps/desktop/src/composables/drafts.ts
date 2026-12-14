/**
 * 会话草稿：按会话 id 存进 localStorage，切会话与冷启动都不丢。
 * 只保留最近若干个会话的草稿，单条超长的直接截断，避免把 localStorage 塞满。
 */
const STORAGE_KEY = 'nenochat.drafts'
const MAX_ENTRIES = 40
const MAX_LENGTH = 8000

/** 读出全部草稿；数据损坏时按空处理，不能让一行坏 JSON 挡住发消息 */
function readAll(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && value.length > 0) result[key] = value
    }
    return result
  } catch {
    return {}
  }
}

function persist(all: Record<string, string>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all))
  } catch {
    /* 隐私模式或配额满：草稿退化成仅本次会话内存态 */
  }
}

/** 读某会话的草稿，没有就返回空串 */
export function readDraft(conversationId: string): string {
  if (!conversationId) return ''
  return readAll()[conversationId] ?? ''
}

/**
 * 写某会话的草稿。空白内容等于删除；写入后把这条挪到末尾，
 * 超出的旧条目按最久未写淘汰。
 */
export function writeDraft(conversationId: string, text: string): void {
  if (!conversationId) return
  const all = readAll()
  const value = text.length > MAX_LENGTH ? text.slice(0, MAX_LENGTH) : text
  delete all[conversationId]
  if (value.trim()) all[conversationId] = value

  const keys = Object.keys(all)
  while (keys.length > MAX_ENTRIES) {
    const oldest = keys.shift()
    if (oldest) delete all[oldest]
  }
  persist(all)
}

/** 删除某会话的草稿（发送成功、会话被删时用） */
export function clearDraft(conversationId: string): void {
  if (!conversationId) return
  const all = readAll()
  if (!(conversationId in all)) return
  delete all[conversationId]
  persist(all)
}
