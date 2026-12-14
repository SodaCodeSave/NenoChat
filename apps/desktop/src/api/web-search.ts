import { API_PREFIX, type ConnectorSearchResult, type FetchedPage, type WebSearchProvider, type WebSearchSetting } from '@nenochat/shared'
import { http } from './http'

const p = (path: string): string => `${API_PREFIX}${path}`

export interface WebSearchSaveInput {
  provider: WebSearchProvider
  enabled?: boolean
  baseUrl?: string | null
  count?: number
  mode?: 'tool' | 'keyword'
  keywords?: string[]
  keywordAlways?: boolean
  /** 留空表示沿用已保存的密钥 */
  apiKey?: string
}

export const webSearchApi = {
  get: () => http.get<{ setting: WebSearchSetting | null }>(p('/web-search')),
  save: (input: WebSearchSaveInput) =>
    http.put<{ setting: WebSearchSetting }>(p('/web-search'), input),
  toggle: (enabled: boolean) =>
    http.post<{ setting: WebSearchSetting }>(p('/web-search/toggle'), { enabled }),
  test: () => http.post<{ ok: boolean; message: string }>(p('/web-search/test')),
  search: (query: string) =>
    http.post<{ results: ConnectorSearchResult[] }>(p('/web-search/search'), { query }),
  fetchPage: (url: string) => http.post<{ page: FetchedPage }>(p('/web-search/fetch'), { url }),
}
