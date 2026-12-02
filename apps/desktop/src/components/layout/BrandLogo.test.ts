import { describe, expect, it } from 'vitest'
import brandLogo from './BrandLogo.vue?raw'
import mark from '@/assets/nenochat-mark.svg?raw'
import wordmark from '@/assets/nenochat-logo.svg?raw'

describe('品牌图标素材', () => {
  it('小图标使用新圆形素材，填充色跟随主题', () => {
    expect(mark).toContain('viewBox="0 0 340.9697265625 340.9688720703125"')
    expect(mark).toContain('fill="currentColor"')
    expect(mark).not.toMatch(/fill="#[0-9A-Fa-f]{3,8}"/)
  })

  it('完整字标使用新文字素材，填充色跟随主题', () => {
    expect(wordmark).toContain('viewBox="0 0 372 96"')
    expect(wordmark).toContain('fill="currentColor"')
    expect(wordmark).not.toMatch(/fill="#[0-9A-Fa-f]{3,8}"/)
  })

  it('组件仍按 mark 开关切换两份素材', () => {
    expect(brandLogo).toContain("import wordmark from '@/assets/nenochat-logo.svg?raw'")
    expect(brandLogo).toContain("import mark from '@/assets/nenochat-mark.svg?raw'")
    expect(brandLogo).toContain('props.mark ? mark : wordmark')
  })
})
