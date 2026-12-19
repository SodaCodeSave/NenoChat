import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/api/http', () => ({
  getBaseUrl: () => 'server',
  resolveFileUrl: (url: string) => `https://example.test${url}`,
}))

describe('附件缓存并发读取', () => {
  beforeEach(() => {
    vi.resetModules()
    const entry = { key: 'server::/image.png', namespace: 'server', path: '/image.png', kind: 'image', size: 4, storedAt: Date.now(), accessedAt: Date.now() }
    const blob = new Blob(['data'], { type: 'image/png' })
    const db = {
      transaction: (store: string) => ({
        objectStore: () => ({
          getAll: () => request([entry]),
          get: () => request(blob),
        }),
      }),
    }
    function request(result: unknown) {
      const req: { result: unknown; onsuccess?: () => void } = { result }
      queueMicrotask(() => req.onsuccess?.())
      return req
    }
    vi.stubGlobal('indexedDB', { open: () => request(db) })
    vi.stubGlobal('localStorage', { getItem: () => null })
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:${Math.random()}`)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  })

  it('同一缓存图片同时被多处使用时只创建一个 URL', async () => {
    const { cachedObjectUrl } = await import('./file-cache')
    const results = await Promise.all(Array.from({ length: 20 }, () => cachedObjectUrl('/image.png')))
    expect(new Set(results).size).toBe(1)
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1)
    expect(await cachedObjectUrl('/image.png')).toBe(results[0])
  })
})
