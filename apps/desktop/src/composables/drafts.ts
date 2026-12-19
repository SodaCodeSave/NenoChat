import { shallowReactive } from 'vue'

const STORAGE_KEY = 'nenochat.drafts.v2'
const MAX_ENTRIES = 40
const MAX_LENGTH = 8000

/** v1 草稿没有账号或服务器归属，不能把其正文迁入任一账号。 */
export function makeDraftKey(
  owner: readonly [serverId: string, userId: string] | null | undefined,
  conversationId: string,
): string {
  return owner && owner[0] && owner[1] && conversationId
    ? JSON.stringify([...owner, conversationId])
    : ''
}

const entries = shallowReactive(new Map<string, string>())
let hydrated = false

function hydrate(): void {
  if (hydrated) return
  hydrated = true
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
    for (const [key, value] of Object.entries(parsed).slice(-MAX_ENTRIES)) {
      if (typeof value === 'string' && value.trim()) entries.set(key, value.slice(0, MAX_LENGTH))
    }
  } catch {
    // 无法恢复时仍可在当前运行期间记草稿。
  }
}

function persist(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {
    // 私密模式或配额不足时仍保留内存中的草稿。
  }
}

export function readDraft(key: string): string {
  if (!key) return ''
  hydrate()
  return entries.get(key) ?? ''
}

/** Map 按键追踪，每一行只订阅自己的角标，不对每行重复反序列化。 */
export function hasDraft(key: string): boolean {
  if (!key) return false
  hydrate()
  return entries.has(key)
}

export function writeDraft(key: string, text: string): void {
  if (!key) return
  hydrate()
  const value = text.slice(0, MAX_LENGTH)
  if (!value.trim()) {
    clearDraft(key)
    return
  }
  if (entries.get(key) === value) return
  entries.delete(key)
  entries.set(key, value)
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value
    if (oldest === undefined) break
    entries.delete(oldest)
  }
  persist()
}

export function clearDraft(key: string): void {
  if (!key) return
  hydrate()
  if (entries.delete(key)) persist()
}
