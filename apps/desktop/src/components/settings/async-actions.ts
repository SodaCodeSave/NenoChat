/** Discard results from an operation after its context has changed. */
export function createRequestGate() {
  let generation = 0
  return {
    invalidate: () => { generation++ },
    start: () => {
      const current = ++generation
      return () => current === generation
    },
  }
}

/** Save must finish successfully before a preview is requested. */
export async function saveThenPreview<T>(save: () => Promise<void>, preview: () => Promise<T>, valid: () => boolean): Promise<T | undefined> {
  await save()
  if (!valid()) return undefined
  const result = await preview()
  return valid() ? result : undefined
}

export async function withTimeout<T>(request: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms) }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Keep loading and failure feedback attached to the initiating row. */
export async function runRowRequest<K, T>(
  states: Map<K, { loading: boolean; message: string }>, key: K,
  request: () => Promise<T>, valid: () => boolean, timeoutMs: number,
): Promise<T | undefined> {
  states.set(key, { loading: true, message: '' })
  try {
    return await withTimeout(request(), timeoutMs)
  } catch {
    if (valid()) states.set(key, { loading: false, message: '价格速查失败或超时，请重试。' })
    return undefined
  } finally {
    if (states.get(key)?.loading) states.set(key, { loading: false, message: '' })
  }
}
