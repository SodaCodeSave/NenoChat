import { describe, expect, it, vi } from 'vitest'

const { loadMock } = vi.hoisted(() => ({ loadMock: vi.fn() }))

vi.mock('@/api/image-generation', () => ({
  imageGenerationApi: { load: loadMock },
}))

import { useImageReveal } from './image-reveal'

describe('useImageReveal', () => {
  it('从服务端加载开关，保存后即时同步且不重复拉取', async () => {
    loadMock.mockResolvedValueOnce({ settings: { revealAnimation: true }, providers: [] })
    const { enabled, ensureLoaded, apply } = useImageReveal()

    await ensureLoaded()
    expect(enabled.value).toBe(true)
    expect(loadMock).toHaveBeenCalledTimes(1)

    apply(false)
    expect(enabled.value).toBe(false)

    await ensureLoaded()
    expect(loadMock).toHaveBeenCalledTimes(1)
  })
})
