import deepseekIcon from '@lobehub/icons-static-svg/icons/deepseek-color.svg?raw'
import deepseekTextIcon from '@lobehub/icons-static-svg/icons/deepseek-text.svg?raw'
import tavilyIcon from '@lobehub/icons-static-svg/icons/tavily-color.svg?raw'
import tavilyTextIcon from '@lobehub/icons-static-svg/icons/tavily-text.svg?raw'
import searxngIcon from '@lobehub/icons-static-svg/icons/searxng-color.svg?raw'
import searxngTextIcon from '@lobehub/icons-static-svg/icons/searxng-text.svg?raw'
import type { WebSearchProvider } from '@nenochat/shared'

export interface WebSearchProviderCard {
  id: WebSearchProvider
  label: string
  description: string
  icon: string
  textIcon: string
  requiresApiKey: boolean
  baseUrlHint: string
  baseUrlPlaceholder: string
  apiKeyHint: string
}

/** 网络搜索服务商卡片；元数据与 shared 的默认配置配套，图标由这里提供 */
export const WEB_SEARCH_PROVIDER_CARDS: WebSearchProviderCard[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    description: '联网搜索接口，返回网页标题与摘要，需要 API Key',
    icon: deepseekIcon,
    textIcon: deepseekTextIcon,
    requiresApiKey: true,
    baseUrlHint: '留空使用官方地址，兼容填 /v1 或完整 tools 路径',
    baseUrlPlaceholder: 'https://api.deepseek.com',
    apiKeyHint: '在 DeepSeek 开放平台创建 API Key，服务端加密保存，只回显掩码',
  },
  {
    id: 'tavily',
    label: 'Tavily',
    description: '面向 AI 的搜索 API，返回结构化网页资料，需要 API Key',
    icon: tavilyIcon,
    textIcon: tavilyTextIcon,
    requiresApiKey: true,
    baseUrlHint: '留空使用官方地址，国内访问不畅时可填自建代理',
    baseUrlPlaceholder: 'https://api.tavily.com',
    apiKeyHint: '在 Tavily 控制台创建 API Key，通常形如 tvly- 开头',
  },
  {
    id: 'searxng',
    label: 'SearXNG',
    description: '自建元搜索实例，聚合多家引擎，自建实例通常无需密钥',
    icon: searxngIcon,
    textIcon: searxngTextIcon,
    requiresApiKey: false,
    baseUrlHint: '填写 SearXNG 实例根地址，需开启 JSON 格式输出',
    baseUrlPlaceholder: 'https://searx.example.com',
    apiKeyHint: '自建实例一般不需要密钥；若实例启用了 Basic Auth，可在此填写口令',
  },
]

export function webSearchProviderCardOf(provider: WebSearchProvider): WebSearchProviderCard {
  return WEB_SEARCH_PROVIDER_CARDS.find((card) => card.id === provider) ?? WEB_SEARCH_PROVIDER_CARDS[0]!
}
