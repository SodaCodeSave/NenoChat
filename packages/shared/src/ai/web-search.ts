import type { WebSearchConfig, WebSearchProvider } from '../entities'
import { DEFAULT_SEARCH_KEYWORDS } from './connectors'

/** 三家服务商的静态信息，前后端共用同一份默认值与提示 */
export interface WebSearchProviderInfo {
  id: WebSearchProvider
  label: string
  description: string
  /** 留空使用的默认端点 */
  defaultBaseUrl: string
  /** 是否需要 API Key；SearXNG 自建实例通常不需要 */
  requiresApiKey: boolean
  /** 端点提示文案 */
  baseUrlHint: string
  /** 端点输入框的占位符 */
  baseUrlPlaceholder: string
  /** API Key 的获取提示 */
  apiKeyHint: string
}

export const WEB_SEARCH_PROVIDERS: WebSearchProviderInfo[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    description: '用 DeepSeek 联网搜索接口检索最新网页资料，需要 API Key。',
    defaultBaseUrl: 'https://api.deepseek.com',
    requiresApiKey: true,
    baseUrlHint: '留空使用官方地址，兼容填 /v1 或完整 tools 路径',
    baseUrlPlaceholder: 'https://api.deepseek.com',
    apiKeyHint: '在 DeepSeek 开放平台创建 API Key，服务端加密保存，只回显掩码',
  },
  {
    id: 'tavily',
    label: 'Tavily',
    description: '面向 AI 的搜索 API，返回结构化的网页标题、摘要与来源。',
    defaultBaseUrl: 'https://api.tavily.com',
    requiresApiKey: true,
    baseUrlHint: '留空使用官方地址，国内访问不畅时可填自建代理',
    baseUrlPlaceholder: 'https://api.tavily.com',
    apiKeyHint: '在 Tavily 控制台创建 API Key，通常形如 tvly- 开头',
  },
  {
    id: 'searxng',
    label: 'SearXNG',
    description: '自建 SearXNG 元搜索实例，可聚合多家搜索引擎，自建实例通常无需密钥。',
    defaultBaseUrl: 'http://localhost:8080',
    requiresApiKey: false,
    baseUrlHint: '填写 SearXNG 实例根地址，需开启 JSON 格式输出',
    baseUrlPlaceholder: 'https://searx.example.com',
    apiKeyHint: '自建实例一般不需要密钥；若实例启用了 Basic Auth，可在此填写口令',
  },
]

export function webSearchProviderInfoOf(provider: WebSearchProvider): WebSearchProviderInfo {
  return WEB_SEARCH_PROVIDERS.find((item) => item.id === provider) ?? WEB_SEARCH_PROVIDERS[0]!
}

export function isWebSearchProvider(value: string): value is WebSearchProvider {
  return WEB_SEARCH_PROVIDERS.some((item) => item.id === value)
}

/** 首次配置的网络搜索默认值；切换服务商时沿用调用方式与触发词，只重置端点 */
export function defaultWebSearchConfig(provider: WebSearchProvider): WebSearchConfig {
  return {
    provider,
    mode: 'tool',
    baseUrl: null,
    count: 5,
    keywords: [...DEFAULT_SEARCH_KEYWORDS],
    keywordAlways: false,
  }
}
