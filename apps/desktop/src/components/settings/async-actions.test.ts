import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequestGate, runRowRequest, saveThenPreview } from './async-actions'

describe('设置中的异步操作', () => {
  afterEach(() => vi.useRealTimers())
  it('保存失败不会发起预览', async () => {
    const preview = vi.fn()
    await expect(saveThenPreview(() => Promise.reject(new Error('save failed')), preview, () => true)).rejects.toThrow('save failed')
    expect(preview).not.toHaveBeenCalled()
  })
  it('保存期间或预览期间切换角色都丢弃旧请求', async () => {
    const gate = createRequestGate()
    let finishSave!: () => void
    const preview = vi.fn().mockResolvedValue('old')
    const first = saveThenPreview(() => new Promise<void>(resolve => { finishSave = resolve }), preview, gate.start())
    gate.invalidate(); finishSave()
    expect(await first).toBeUndefined()
    expect(preview).not.toHaveBeenCalled()
    let finishPreview!: (value: string) => void
    const second = saveThenPreview(async () => {}, () => new Promise<string>(resolve => { finishPreview = resolve }), gate.start())
    await Promise.resolve()
    gate.invalidate(); finishPreview('old')
    expect(await second).toBeUndefined()
  })
  it('超时只在发起行显示错误，其他行仍可成功', async () => {
    vi.useFakeTimers()
    const states = new Map<string, { loading: boolean; message: string }>()
    const first = runRowRequest(states, 'a', () => new Promise<string>(() => {}), () => true, 10000)
    const second = runRowRequest(states, 'b', async () => 'price', () => true, 10000)
    expect(await second).toBe('price')
    await vi.advanceTimersByTimeAsync(10000)
    expect(await first).toBeUndefined()
    expect(states.get('a')?.message).toContain('超时')
    expect(states.get('b')).toEqual({ loading: false, message: '' })
  })
})
