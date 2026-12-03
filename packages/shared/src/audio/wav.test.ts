import { describe, expect, it } from 'vitest'
import { downsamplePcm, encodeWavPcm16, mergePcmChunks } from './wav'

describe('encodeWavPcm16', () => {
  it('写出 44 字节头与 16bit 单声道数据', () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1])
    const wav = encodeWavPcm16(samples, 16_000)
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)

    expect(wav.byteLength).toBe(44 + samples.length * 2)
    expect(String.fromCharCode(...wav.subarray(0, 4))).toBe('RIFF')
    expect(String.fromCharCode(...wav.subarray(8, 12))).toBe('WAVE')
    expect(String.fromCharCode(...wav.subarray(36, 40))).toBe('data')
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint32(24, true)).toBe(16_000)
    expect(view.getUint16(34, true)).toBe(16)
    expect(view.getUint32(40, true)).toBe(samples.length * 2)
    expect(view.getInt16(44, true)).toBe(0)
    expect(view.getInt16(46, true)).toBe(16384)
    expect(view.getInt16(48, true)).toBe(-16384)
    expect(view.getInt16(50, true)).toBe(32767)
  })

  it('超出 [-1,1] 的采样被削顶，不溢出', () => {
    const wav = encodeWavPcm16(new Float32Array([2, -3]), 8_000)
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
    expect(view.getInt16(44, true)).toBe(32767)
    expect(view.getInt16(46, true)).toBe(-32768)
  })
})

describe('downsamplePcm', () => {
  it('按区间均值降采样到目标采样率', () => {
    const samples = new Float32Array([0, 1, 0, 1, 0, 1, 0, 1])
    const result = downsamplePcm(samples, 48_000, 16_000)
    expect(result).toHaveLength(2)
    expect(result[0]).toBeCloseTo(1 / 3)
    expect(result[1]).toBeCloseTo(2 / 3)
  })

  it('目标采样率不低于源采样率时原样返回', () => {
    const samples = new Float32Array([0.1, 0.2])
    expect(downsamplePcm(samples, 16_000, 16_000)).toBe(samples)
    expect(downsamplePcm(samples, 16_000, 48_000)).toBe(samples)
  })
})

describe('mergePcmChunks', () => {
  it('按顺序拼接多个采样块', () => {
    const merged = mergePcmChunks([new Float32Array([1, 2]), new Float32Array([3])])
    expect([...merged]).toEqual([1, 2, 3])
  })

  it('空列表返回空采样', () => {
    expect(mergePcmChunks([])).toHaveLength(0)
  })
})
