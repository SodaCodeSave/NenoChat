import type { ProviderRow } from '../db/repo/ai'
import { allowPrivateAiEndpoint } from '../env'
import { assertPublicUrl } from '../util/ssrf'

/**
 * 向量化：OpenAI 兼容的 /embeddings 端点。
 * 没配向量模型、上游不支持、超时，一律返回 null —— 调用方退回关键词打分，
 * 记忆系统不能在「没配 embedding」时直接瘫掉。
 */

export interface EmbeddingTarget {
  provider: ProviderRow
  model: string
}

/** 余弦相似度：维度不一致直接判 0，避免脏向量把排序带偏 */
export function cosine(a: number[] | null, b: number[] | null): number {
  if (!a || !b || a.length === 0 || a.length !== b.length) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!
    const y = b[i]!
    dot += x * y
    na += x * x
    nb += y * y
  }
  if (na === 0 || nb === 0) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

function apiKeyOf(provider: ProviderRow): string {
  return provider.api_key_enc ?? ''
}

/**
 * 批量向量化。单次最多 64 条，超出自动分批。
 * 返回数组与入参等长，失败的槽位是 null。
 */
export async function embedTexts(
  target: EmbeddingTarget,
  texts: string[],
  timeoutMs = 30_000,
): Promise<Array<number[] | null>> {
  const out: Array<number[] | null> = texts.map(() => null)
  if (texts.length === 0) return out

  const base = target.provider.base_url.trimEnd().replace(/\/$/, '')
  const url = base.endsWith('/embeddings') ? base : `${base}/embeddings`

  try {
    await assertPublicUrl(url, { allowPrivate: allowPrivateAiEndpoint })
  } catch {
    return out
  }

  for (let offset = 0; offset < texts.length; offset += 64) {
    const batch = texts.slice(offset, offset + 64)
    const vectors = await requestBatch(url, apiKeyOf(target.provider), target.model, batch, timeoutMs)
    if (!vectors) continue
    vectors.forEach((vector, index) => {
      out[offset + index] = vector
    })
  }
  return out
}

async function requestBatch(
  url: string,
  apiKey: string,
  model: string,
  batch: string[],
  timeoutMs: number,
): Promise<Array<number[] | null> | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({ model, input: batch }),
      signal: controller.signal,
    })
    if (!response.ok) return null

    const payload = (await response.json()) as {
      data?: Array<{ embedding?: unknown; index?: number }>
    }
    if (!Array.isArray(payload.data)) return null

    const out: Array<number[] | null> = batch.map(() => null)
    payload.data.forEach((item, fallbackIndex) => {
      const index = typeof item.index === 'number' ? item.index : fallbackIndex
      if (!Array.isArray(item.embedding)) return
      const vector = item.embedding.filter((v): v is number => typeof v === 'number')
      if (vector.length > 0 && index >= 0 && index < out.length) out[index] = vector
    })
    return out
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
