/** Price Radar is queried only on explicit user action. No provider data is sent. */
const ROOT = 'https://sodacodesave.github.io/llm-price-radar/api/v1/'

type Vendor = { id: string; name?: string; compat?: string[]; lobeIconId?: string | null; apiBase?: string; pricingUrl?: string }
type Model = { vendorId: string; modelId: string; apiBase?: string; input: number | null; output: number | null; cachedInput?: number | null; unit?: string; category?: string; tiers?: unknown[]; sourceUrl?: string; updatedAt: string }
export type PriceSuggestion = { input: number; output: number; cached: number | null; source: string; checked: string }

type ProviderIdentity = { name: string; baseUrl: string }
export type PriceCatalog = { vendors: Vendor[]; models: Model[]; pricesCompatible: boolean; pricesError?: Error }
let cached: { until: number; promise: Promise<PriceCatalog> } | undefined

export function loadPriceCatalog(fetcher: typeof fetch = fetch): Promise<PriceCatalog> {
  if (fetcher === fetch && cached && cached.until > Date.now()) return cached.promise
  const read = async (file: string) => {
    const response = await fetcher(ROOT + file, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal: AbortSignal.timeout(10_000) })
    if (!response.ok) throw new Error('价格速查暂不可用')
    return response.json()
  }
  const modelResult = read('models.json').then(
    (catalog) => ({ catalog, error: undefined }),
    (error: unknown) => ({ catalog: null, error: error instanceof Error ? error : new Error('价格速查暂不可用') }),
  )
  const promise = Promise.all([modelResult, read('vendors.json')]).then(([{ catalog, error }, directory]) => {
    if (!Array.isArray(directory?.vendors) || directory.schemaVersion !== 1) throw new Error('价格速查暂不可用')
    return {
      vendors: directory.vendors.filter((v: unknown): v is Vendor => !!v && typeof v === 'object' && typeof (v as Vendor).id === 'string'),
      models: Array.isArray(catalog?.models) ? catalog.models.filter((m: unknown): m is Model => !!m && typeof m === 'object') : [],
      pricesError: error,
      pricesCompatible: catalog?.schemaVersion === 1 && catalog.currency === 'CNY' && Array.isArray(catalog.models),
    }
  })
  if (fetcher === fetch) {
    cached = { until: Date.now() + 5 * 60_000, promise }
    const clear = () => { if (cached?.promise === promise) cached = undefined }
    void promise.then((data) => { if (data.pricesError) clear() }, clear)
  }
  return promise
}

function safeRemoteBase(base: unknown): base is string {
  if (typeof base !== 'string') return false
  try {
    const url = new URL(base)
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      !url.search && !url.hash && /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(url.hostname) &&
      !/\.(?:local|localhost|internal|test|invalid|example)$/i.test(url.hostname) &&
      base === url.origin + (url.pathname === '/' ? '' : url.pathname.replace(/\/$/, ''))
  } catch { return false }
}

export function listRadarPresets(data: PriceCatalog, builtins: ProviderIdentity[]) {
  return data.vendors.flatMap((v) => {
    if (!safeRemoteBase(v.apiBase) || !Array.isArray(v.compat) || !v.compat.includes('openai') ||
        typeof v.name !== 'string' || !v.name.trim() ||
        builtins.some(p => p.baseUrl === v.apiBase ||
          (v.id === 'deepseek' && v.apiBase === 'https://api.deepseek.com' && p.baseUrl === 'https://api.deepseek.com/v1')) ||
        data.vendors.filter(x => x.apiBase === v.apiBase).length !== 1 ||
        data.vendors.filter(x => x.id === v.id).length !== 1) return []
    const model = data.models.find(m => m.vendorId === v.id && typeof m.modelId === 'string' &&
      m.modelId.trim() && (m.category === 'chat' || m.category === 'reasoning') &&
      (!m.apiBase || m.apiBase === v.apiBase))?.modelId ?? ''
    return [{ id: 'radar:' + v.id, label: v.name, name: v.name, baseUrl: v.apiBase, model, lobeIconId: v.lobeIconId }]
  })
}

export function catalogPrice(data: PriceCatalog, baseUrl: string, modelId: string, presets: ProviderIdentity[], providerName: string): PriceSuggestion | null {
  if (!data.pricesCompatible) return null
  if (![...presets, ...listRadarPresets(data, presets)].some(p => p.name === providerName && p.baseUrl === baseUrl)) return null
  const { vendors: directory, models } = data
  const vendors: Vendor[] = directory.filter((v: Vendor) => v.apiBase === baseUrl)
  if (vendors.length !== 1) return null
  const vendor = vendors[0]!
  const matches: Model[] = models.filter((m: Model) => m.vendorId === vendor.id && m.modelId === modelId)
  if (matches.length !== 1) return null
  const m = matches[0]!
  if ((m.apiBase && m.apiBase !== baseUrl) || (m.tiers && (!Array.isArray(m.tiers) || m.tiers.length > 0))) return null
  if (m.unit !== 'per_1m_tokens' && m.unit !== 'per_1k_tokens') return null
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0
  if (!valid(m.input) || !valid(m.output) || (m.cachedInput != null && !valid(m.cachedInput))) return null
  const source = m.sourceUrl || vendor.pricingUrl
  if (typeof source !== 'string' || !/^https:\/\//.test(source) || !/^\d{4}-\d{2}-\d{2}$/.test(m.updatedAt)) return null
  const factor = m.unit === 'per_1k_tokens' ? 1000 : 1
  return { input: m.input * factor, output: m.output * factor, cached: m.cachedInput == null ? null : m.cachedInput * factor, source, checked: m.updatedAt }
}

export async function lookupPrice(baseUrl: string, modelId: string, presets: ProviderIdentity[], providerName: string, fetcher: typeof fetch = fetch): Promise<PriceSuggestion | null> {
  const data = await loadPriceCatalog(fetcher)
  if (data.pricesError) throw data.pricesError
  return catalogPrice(data, baseUrl, modelId, presets, providerName)
}

/** Apply only fields that are still empty at confirmation time. */
export function fillEmptyPrices(entry: { priceInput: number | null; priceOutput: number | null; priceCached: number | null }, suggestion: PriceSuggestion): void {
  entry.priceInput ??= suggestion.input
  entry.priceOutput ??= suggestion.output
  entry.priceCached ??= suggestion.cached
}
