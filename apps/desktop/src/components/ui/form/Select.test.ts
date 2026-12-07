import { describe, expect, it } from 'vitest'
import source from './Select.vue?raw'

describe('Select', () => {
  it('选项与选择框都支持 SVG 图标，未传时保持原样', () => {
    expect(source).toContain('icon?: string | null')
    expect(source).toContain('triggerIcon?: string | null')
    expect(source).toContain('v-if="triggerIcon !== undefined"')
    expect(source).toContain('v-if="option.icon !== undefined"')
  })

  it('图标匹配不到时显示兜底图标', () => {
    expect(source.match(/<Icon v-else name="sparkles"/g)).toHaveLength(2)
  })
})
