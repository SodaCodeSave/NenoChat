const historyDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' })

export function formatHistoryDate(timestamp: number): string {
  return Number.isFinite(timestamp) && Math.abs(timestamp) <= 8.64e15
    ? historyDate.format(timestamp)
    : ''
}

/** 始终返回纯文本片段，不将聊天内容作为 HTML 渲染。 */
export function historySearchPreview(content: string, query: string): { before: string; match: string; after: string } {
  const text = content.replace(/\s+/g, ' ').trim()
  const term = query.replace(/[%_]/g, '').replace(/\s+/g, ' ').trim()
  const index = term ? text.toLowerCase().indexOf(term.toLowerCase()) : -1
  if (index === -1) return { before: text.slice(0, 128), match: '', after: text.length > 128 ? '…' : '' }
  const start = Math.max(0, index - 44)
  const end = Math.min(text.length, index + term.length + 76)
  return {
    before: (start ? '…' : '') + text.slice(start, index),
    match: text.slice(index, index + term.length),
    after: text.slice(index + term.length, end) + (end < text.length ? '…' : ''),
  }
}
