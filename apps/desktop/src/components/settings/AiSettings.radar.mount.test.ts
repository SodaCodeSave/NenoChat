// @vitest-environment happy-dom
import { createApp } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AiSettings from './AiSettings.vue'

const state = vi.hoisted(() => ({ providers: [] as Array<Record<string, unknown>> }))
vi.mock('@/api/ai', () => ({
  aiApi: {
    providers: async () => ({ providers: state.providers }),
    balance: async () => ({ enabled: false, balance: 0, rechargeUrl: null, models: [], ad: null }),
    createProvider: async (payload: Record<string, unknown>) => {
      const provider = { id: String(state.providers.length + 1), ...payload }
      state.providers.push(provider)
      return { provider }
    },
  },
}))
vi.mock('@/stores/ai', () => ({
  useAiStore: () => ({ globalSettings: null, modelsByProvider: {}, load: async () => {}, loadModels: async () => [] }),
}))
vi.mock('@/stores/settings-status', () => ({
  useSettingsStatusStore: () => ({ begin() {}, succeed() {}, fail() {} }),
}))

function byButton(root: HTMLElement, label: string) {
  return Array.from(root.querySelectorAll('button')).find(button =>
    button.textContent?.trim() === label || button.getAttribute('aria-label') === label)
}
function click(root: HTMLElement, label: string) {
  const node = byButton(root, label)
  expect(node, label).toBeDefined()
  node?.click()
}

describe('AI 供应商价格速查界面', () => {
  afterEach(() => { vi.unstubAllGlobals(); state.providers.length = 0 })

  it('保留无价供应商，只有可报价模型显示导入按钮，保存重开也仍可用', async () => {
    const vendors = [
      { id: 'no-price', name: 'No Price', apiBase: 'https://api.no-price.ai/v1', compat: ['openai'] },
      { id: 'catalog', name: 'Catalog AI', apiBase: 'https://api.catalog.ai/v1', compat: ['openai'] },
    ]
    const model = { modelId: 'chat-one', category: 'chat', input: 1, output: 2, unit: 'per_1m_tokens',
      sourceUrl: 'https://catalog.ai/prices', updatedAt: '2026-12-01' }
    const models = [{ ...model, vendorId: 'catalog' }, { ...model, vendorId: 'no-price', tiers: [{}] }]
    const fetcher = vi.fn(async (url: string) => ({
      ok: true,
      json: async () => ({ schemaVersion: 1, currency: 'CNY', ...(url.endsWith('vendors.json') ? { vendors } : { models }) }),
    }))
    vi.stubGlobal('fetch', fetcher)
    const root = document.createElement('div')
    document.body.append(root)
    const app = createApp(AiSettings)
    app.mount(root)
    try {
      await vi.waitFor(() => expect(byButton(root, '展开其他供应商')).toBeDefined())
      expect(fetcher).not.toHaveBeenCalled()
      click(root, '展开其他供应商')
      await vi.waitFor(() => expect(byButton(root, 'No Price')).toBeDefined())
      click(root, 'No Price')
      await vi.waitFor(() => expect(byButton(root, '保存服务商')).toBeDefined())
      expect(root.querySelector<HTMLInputElement>('#provider-base-url')?.value).toBe(vendors[0]?.apiBase)
      expect(byButton(root, '从价格速查带入')).toBeUndefined()
      click(root, '取消')

      await vi.waitFor(() => expect(byButton(root, 'Catalog AI')).toBeDefined())
      click(root, 'Catalog AI')
      await vi.waitFor(() => expect(byButton(root, '从价格速查带入')).toBeDefined())
      click(root, '保存服务商')
      await vi.waitFor(() => expect(byButton(root, '编辑服务商')).toBeDefined())
      click(root, '编辑服务商')
      await vi.waitFor(() => expect(byButton(root, '从价格速查带入')).toBeDefined())
      expect(state.providers[0]).toMatchObject({ name: 'Catalog AI', baseUrl: vendors[1]?.apiBase })
      expect(fetcher).toHaveBeenCalledTimes(2)
    } finally {
      app.unmount()
      root.remove()
    }
  })
})
