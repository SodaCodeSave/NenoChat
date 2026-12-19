import { API_PREFIX, type SearchResponse } from '@nenochat/shared'
import { http } from './http'

const p = (path: string): string => `${API_PREFIX}${path}`

export const searchApi = {
  /** 传 conversationId 即限定在单个会话内搜索，短关键词也允许 */
  query: (
    q: string,
    scope: 'all' | 'messages' | 'users' | 'conversations' = 'all',
    limit = 20,
    conversationId?: string,
    beforeSeq?: number,
  ) =>
    http.get<SearchResponse>(p('/search'), {
      query: conversationId ? { q, scope, limit, conversationId, ...(beforeSeq === undefined ? {} : { beforeSeq }) } : { q, scope, limit },
    }),
}
