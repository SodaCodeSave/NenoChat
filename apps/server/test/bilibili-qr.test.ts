import { describe, expect, it } from 'vitest'
import { extractLoginCookie, mapQrStatus } from '../src/services/bilibili-qr-service'

describe('extractLoginCookie', () => {
  it('挑出登录态 Cookie 并拼成请求头格式', () => {
    const cookies = extractLoginCookie([
      'SESSDATA=abc%2F123; Domain=.bilibili.com; Path=/; HttpOnly',
      'bili_jct=token456; Path=/',
      'DedeUserID=12345; Path=/',
      'DedeUserID__ckMd5=deadbeef; Path=/',
      'sid=xyz; Path=/',
    ])
    expect(cookies).toBe(
      'SESSDATA=abc%2F123; bili_jct=token456; DedeUserID=12345; DedeUserID__ckMd5=deadbeef; sid=xyz',
    )
  })

  it('丢掉追踪 Cookie 和过期项', () => {
    expect(
      extractLoginCookie([
        'buvid3=tracking; Path=/',
        'SESSDATA=; Path=/; Max-Age=0',
        'SESSDATA=real; Path=/',
      ]),
    ).toBe('SESSDATA=real')
  })

  it('没有登录态时返回空串', () => {
    expect(extractLoginCookie(['buvid3=abc; Path=/', 'not-cookie'])).toBe('')
  })
})

describe('mapQrStatus', () => {
  it('B 站状态码映射为本应用状态', () => {
    expect(mapQrStatus(0)).toBe('success')
    expect(mapQrStatus(86038)).toBe('expired')
    expect(mapQrStatus(86090)).toBe('scanned')
    expect(mapQrStatus(86101)).toBe('wait')
  })

  it('未知状态码抛错', () => {
    expect(() => mapQrStatus(99999)).toThrow('扫码状态无法识别')
  })
})
