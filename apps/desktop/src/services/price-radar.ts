/** Price Radar is queried only on explicit user action. No provider data is sent. */
const ROOT = 'https://sodacodesave.github.io/llm-price-radar/api/v1/'

type Vendor = { id: string; apiBase?: string; pricingUrl?: string }
type Model = { vendorId: string; modelId: string; apiBase?: string; input: number | null; output: number | null; cachedInput?: number | null; unit?: string; tiers?: unknown[]; sourceUrl?: string; updatedAt: string }
export type PriceSuggestion = { input: number; output: number; cached: number | null; source: string; checked: string }

export async function lookupPrice(baseUrl: string, modelId: string, presets: { name: string; baseUrl: string }[], providerName: string, fetcher: typeof fetch = fetch): Promise<PriceSuggestion | null> {
  // A custom channel, renamed provider, or altered endpoint cannot establish vendor identity.
  if (!presets.some(p => p.name === providerName && p.baseUrl === baseUrl)) return null
  const get = async (file: string) => {
    const response = await fetcher(ROOT + file, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' })
    if (!response.ok) throw new Error('价格速查暂不可用')
    return response.json()
  }
  const [catalog, directory] = await Promise.all([get('models.json'), get('vendors.json')])
  if (catalog.schemaVersion !== 1 || directory.schemaVersion !== 1 || catalog.currency !== 'CNY' || !Array.isArray(catalog.models) || !Array.isArray(directory.vendors)) return null
  const vendors: Vendor[] = directory.vendors.filter((v: Vendor) => v.apiBase === baseUrl)
  if (vendors.length !== 1) return null
  const vendor = vendors[0]!
  const matches: Model[] = catalog.models.filter((m: Model) => m.vendorId === vendor.id && m.modelId === modelId)
  if (matches.length !== 1) return null
  const m = matches[0]!
  if ((m.apiBase && m.apiBase !== baseUrl) || (m.tiers && (!Array.isArray(m.tiers) || m.tiers.length > 0))) return null
  if (m.unit !== 'per_1m_tokens' && m.unit !== 'per_1k_tokens') return null
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0
  if (!valid(m.input) || !valid(m.output) || (m.cachedInput != null && !valid(m.cachedInput))) return null
  const source = m.sourceUrl || vendor.pricingUrl
  if (!source || !/^https:\/\//.test(source) || !/^\d{4}-\d{2}-\d{2}$/.test(m.updatedAt)) return null
  const factor = m.unit === 'per_1k_tokens' ? 1000 : 1
  return { input: m.input * factor, output: m.output * factor, cached: m.cachedInput == null ? null : m.cachedInput * factor, source, checked: m.updatedAt }
}

/** Apply only fields that are still empty at confirmation time. */
export function fillEmptyPrices(entry: { priceInput: number | null; priceOutput: number | null; priceCached: number | null }, suggestion: PriceSuggestion): void {
  entry.priceInput ??= suggestion.input
  entry.priceOutput ??= suggestion.output
  entry.priceCached ??= suggestion.cached
}
