import { describe, expect, it } from 'vitest'
import { WEB_SEARCH_PROVIDER_CARDS, webSearchProviderCardOf } from './web-search'

describe('网络搜索服务商卡片', () => {
  it('三家服务商都在，且各有图标与字标', () => {
    expect(WEB_SEARCH_PROVIDER_CARDS.map((card) => card.id)).toEqual([
      'deepseek',
      'tavily',
      'searxng',
    ])
    for (const card of WEB_SEARCH_PROVIDER_CARDS) {
      expect(card.icon).toContain('<svg')
      expect(card.textIcon).toContain('<svg')
      expect(card.description.length).toBeGreaterThan(0)
    }
  })

  it('只有 DeepSeek 与 Tavily 强制要求 API Key，SearXNG 自建实例可留空', () => {
    expect(webSearchProviderCardOf('deepseek').requiresApiKey).toBe(true)
    expect(webSearchProviderCardOf('tavily').requiresApiKey).toBe(true)
    expect(webSearchProviderCardOf('searxng').requiresApiKey).toBe(false)
  })
})
