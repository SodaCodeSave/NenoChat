import { describe, expect, it } from 'vitest'
import {
  WEB_SEARCH_PROVIDERS,
  defaultWebSearchConfig,
  isWebSearchProvider,
  webSearchProviderInfoOf,
} from './web-search'

describe('网络搜索服务商元数据', () => {
  it('三家服务商都有默认端点与提示文案', () => {
    expect(WEB_SEARCH_PROVIDERS.map((item) => item.id)).toEqual(['deepseek', 'tavily', 'searxng'])
    for (const item of WEB_SEARCH_PROVIDERS) {
      expect(item.defaultBaseUrl).toMatch(/^https?:\/\//)
      expect(item.label.length).toBeGreaterThan(0)
      expect(item.baseUrlHint.length).toBeGreaterThan(0)
    }
  })

  it('身份判定与查表一致，未知服务商回落到 DeepSeek', () => {
    expect(isWebSearchProvider('tavily')).toBe(true)
    expect(isWebSearchProvider('bing')).toBe(false)
    expect(webSearchProviderInfoOf('searxng').requiresApiKey).toBe(false)
    expect(webSearchProviderInfoOf('bing' as never).id).toBe('deepseek')
  })

  it('默认配置按工具模式，带内置触发词', () => {
    const config = defaultWebSearchConfig('tavily')
    expect(config.provider).toBe('tavily')
    expect(config.mode).toBe('tool')
    expect(config.count).toBe(5)
    expect(config.keywords.length).toBeGreaterThan(0)
  })
})
