import type { AiProviderModel } from '@nenochat/shared'

/** 一次调用的 token 用量，用于按单价估算费用 */
export interface PricingUsage {
  promptTokens?: number | null
  completionTokens?: number | null
  cachedTokens?: number | null
}

/**
 * 按模型单价估算一次调用的费用（元）。
 * 缓存命中的 prompt 部分按缓存价（未配则按输入价），其余按输入价，completion 按输出价。
 * 模型未找到或未配价格返回 0。
 */
export function costOfModels(
  models: AiProviderModel[] | null,
  model: string | null,
  usage: PricingUsage,
): number {
  if (!model) return 0
  const entry = models?.find((m) => m.model === model)
  if (!entry) return 0
  const priceIn = entry.priceInput
  const priceOut = entry.priceOutput
  if (priceIn === null && priceOut === null) return 0
  const prompt = usage.promptTokens ?? 0
  const cached = Math.min(usage.cachedTokens ?? 0, prompt)
  const uncached = prompt - cached
  const cachedPrice = entry.priceCached ?? priceIn
  return (
    (uncached / 1_000_000) * (priceIn ?? 0) +
    (cached / 1_000_000) * (cachedPrice ?? 0) +
    ((usage.completionTokens ?? 0) / 1_000_000) * (priceOut ?? 0)
  )
}
