import { describe, expect, it } from 'vitest'
import source from './WebSearchSettings.vue?raw'

describe('WebSearchSettings', () => {
  it('三家服务商以卡片形式选择，一次只保存一家', () => {
    expect(source).toContain('WEB_SEARCH_PROVIDER_CARDS')
    expect(source).toContain('@click="selectProvider(card.id)"')
    expect(source).toContain('selectedProvider.value = provider')
    expect(source).toContain("provider: selectedProvider.value")
  })

  it('SearXNG 不强制密钥，其余两家必填', () => {
    expect(source).toContain('v-if="activeCard.requiresApiKey"')
    expect(source).toContain('需要填写 API Key')
    expect(source).toContain('activeCard.apiKeyHint')
    expect(source).toContain('requiresApiKey')
  })

  it('关键词模式才有触发词配置，留空即每次联网', () => {
    expect(source).toContain('v-if="form.mode === \'keyword\'"')
    expect(source).toContain('id="web-search-keywords"')
    expect(source).toContain('restoreKeywords')
    expect(source).toContain('留空就是每次对话都联网')
  })

  it('提供连通性测试与保存，密钥只显示掩码', () => {
    expect(source).toContain('webSearchApi.test()')
    expect(source).toContain('webSearchApi.save(')
    expect(source).toContain('savedMaskedKey')
    expect(source).toContain('留空表示不修改')
  })
})
