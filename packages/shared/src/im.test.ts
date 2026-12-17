import { describe, expect, it } from 'vitest'
import { imPlatformName } from './im'

describe('IM 来源平台名', () => {
  it('微信适配器显示微信', () => {
    expect(imPlatformName('weixin')).toBe('微信')
  })

  it('QQ 适配器显示 QQ', () => {
    expect(imPlatformName('qq')).toBe('QQ')
    expect(imPlatformName('onebot11')).toBe('QQ')
  })
})
