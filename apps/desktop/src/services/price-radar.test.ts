import { describe, expect, it, vi } from 'vitest'
import { catalogPrice, fillEmptyPrices, listRadarPresets, loadPriceCatalog, lookupPrice } from './price-radar'

const base = 'https://api.example.com/v1'
const presets = [{ name: 'Example', baseUrl: base }]
const model = { vendorId: 'example', modelId: 'model', input: 1, output: 2, cachedInput: 0.1, unit: 'per_1k_tokens', updatedAt: '2026-01-02', sourceUrl: 'https://example.com/pricing' }
const vendor = { id: 'example', apiBase: base }
function stub(models: unknown[] = [model], vendors: unknown[] = [vendor], currency = 'CNY') {
  return vi.fn(async (url: string | URL | Request) => ({ ok: true, json: async () => String(url).endsWith('models.json') ? { schemaVersion: 1, currency, models } : { schemaVersion: 1, vendors } })) as unknown as typeof fetch
}
const lookup = (fetcher: typeof fetch, name = 'Example', id = 'model') => lookupPrice(base, id, presets, name, fetcher)
describe('价格速查', () => {
  it('精确匹配并转换千 token 单位；请求不携带凭据或配置', async () => {
    const fetcher = stub()
    expect(await lookup(fetcher)).toEqual({ input: 1000, output: 2000, cached: 100, source: model.sourceUrl, checked: model.updatedAt })
    expect(fetcher).toHaveBeenCalledTimes(2)
    for (const [url, options] of vi.mocked(fetcher).mock.calls) {
      expect(String(url)).toMatch(/^https:\/\/sodacodesave\.github\.io\/llm-price-radar\/api\/v1\/(models|vendors)\.json$/)
      expect(options).toEqual({ credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal: expect.any(AbortSignal) })
    }
  })
  it('拒绝不匹配、自定义渠道、分档及不兼容单位或币种', async () => {
    expect(await lookup(stub(), 'Custom')).toBeNull()
    expect(await lookup(stub(), 'Example', 'Model')).toBeNull()
    expect(await lookup(stub([{ ...model, tiers: [{ condition: 'peak' }] }]))).toBeNull()
    expect(await lookup(stub([{ ...model, unit: 'per_call' }]))).toBeNull()
    expect(await lookup(stub([model], [vendor], 'USD'))).toBeNull()
  })
  it('拒绝模型或供应商歧义', async () => {
    expect(await lookup(stub([model, model]))).toBeNull()
    expect(await lookup(stub([model], [vendor, vendor]))).toBeNull()
  })
  it('确认时只填空值，保留已有价格和零值', () => {
    const entry = { priceInput: 9, priceOutput: null, priceCached: 0 }
    fillEmptyPrices(entry, { input: 1, output: 2, cached: 3, source: model.sourceUrl, checked: model.updatedAt })
    expect(entry).toEqual({ priceInput: 9, priceOutput: 2, priceCached: 0 })
  })
  it('网络失败向调用方报告', async () => {
    await expect(lookup(vi.fn().mockRejectedValue(new Error('offline')))).rejects.toThrow('offline')
  })
})

describe('价格速查额外预设', () => {
  const otherBase = 'https://api.partner.ai/v1'
  const noPriceBase = 'https://api.noprice.ai/v1'
  const remote = { id: 'remote', name: 'Partner', apiBase: otherBase, compat: ['openai'], lobeIconId: 'OpenRouter' }
  const noPrice = { id: 'noprice', name: 'No Price', apiBase: noPriceBase, compat: ['openai'] }
  const remoteModel = { ...model, vendorId: 'remote' }

  it('保留无兼容报价的供应商预设，仅不给该模型报价', async () => {
    const data = await loadPriceCatalog(stub([remoteModel, { ...model, vendorId: 'noprice', unit: 'per_call' }], [remote, noPrice, vendor]))
    expect(listRadarPresets(data, presets).map(p => p.name)).toEqual(['Partner', 'No Price'])
    expect(catalogPrice(data, noPriceBase, 'model', presets, 'No Price')).toBeNull()
    expect(catalogPrice(data, otherBase, 'model', presets, 'Partner')?.output).toBe(2000)
    expect(catalogPrice(data, otherBase, 'model', presets, 'Renamed')).toBeNull()
  })

  it('模型价格资源失败时，供应商仍可列出，但价格是未知而非不支持', async () => {
    const data = await loadPriceCatalog(vi.fn(async (url) => {
      if (String(url).endsWith('models.json')) throw new Error('offline')
      return { ok: true, json: async () => ({ schemaVersion: 1, vendors: [remote] }) } as Response
    }))
    expect(listRadarPresets(data, presets)).toMatchObject([{ name: 'Partner', model: '' }])
    expect(data.pricesError?.message).toBe('offline')
    expect(data.pricesCompatible).toBe(false)
  })

  it('只用明确的对话模型作为默认值，并排除 DeepSeek 的已知地址别名', async () => {
    const data = await loadPriceCatalog(stub([
      { ...remoteModel, category: 'image' },
      { ...remoteModel, category: 'reasoning', modelId: 'chat-model' },
    ], [remote, { ...remote, id: 'deepseek', apiBase: 'https://api.deepseek.com' }]))
    const candidates = listRadarPresets(data, [...presets, { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' }])
    expect(candidates).toMatchObject([{ name: 'Partner', model: 'chat-model' }])
  })

  it('排除有歧义、非 OpenAI 兼容以及不安全的端点', async () => {
    const data = await loadPriceCatalog(stub([remoteModel], [
      remote, { ...remote, id: 'alias' }, { ...noPrice, compat: ['anthropic'] },
      { ...remote, id: 'private', apiBase: 'https://127.0.0.1/v1' },
      { ...remote, id: 'userinfo', apiBase: 'https://user@api.partner.ai/v1' },
    ]))
    expect(listRadarPresets(data, presets)).toEqual([])
  })
})
