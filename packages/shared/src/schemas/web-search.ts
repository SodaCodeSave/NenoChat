import { z } from 'zod'
import { WEB_SEARCH_PROVIDERS } from '../ai/web-search'

const WebSearchProviderSchema = z.enum(
  WEB_SEARCH_PROVIDERS.map((item) => item.id) as [string, ...string[]],
)

/** 网络搜索设置：一次只启用一家，切换服务商时旧凭据被替换 */
export const WebSearchSaveSchema = z.object({
  provider: WebSearchProviderSchema,
  enabled: z.boolean().optional(),
  baseUrl: z.string().trim().max(512).nullable().optional(),
  count: z.number().int().min(1).max(20).optional(),
  mode: z.enum(['tool', 'keyword']).optional(),
  keywords: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
  keywordAlways: z.boolean().optional(),
  /** 留空表示沿用已保存的密钥 */
  apiKey: z.string().max(1024).optional(),
})

export type WebSearchSaveInput = z.infer<typeof WebSearchSaveSchema>

export const WebSearchQuerySchema = z.object({
  query: z.string().trim().min(1).max(128),
})

export const WebSearchFetchSchema = z.object({
  url: z.string().trim().min(8).max(8192),
})

export const WebSearchToggleSchema = z.object({
  enabled: z.boolean(),
})
