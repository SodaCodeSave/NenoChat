import { describe, expect, it } from 'vitest'
import source from './Select.vue?raw'

describe('Select', () => {
  it('选项与选择框都支持 SVG 图标，未传时保持原样', () => {
    expect(source).toContain('icon?: string | null')
    expect(source).toContain('triggerIcon?: string | null')
    expect(source).toContain('v-else-if="triggerIcon !== undefined"')
    expect(source).toContain('v-else-if="option.icon !== undefined"')
  })

  it('图标匹配不到时显示兜底图标', () => {
    expect(source.match(/<Icon v-else name="sparkles"/g)).toHaveLength(2)
  })

  it('选项可带头像，选择框与下拉项都在名字前显示，未传时保持原样', () => {
    expect(source).toContain("import Avatar from '../Avatar.vue'")
    expect(source).toContain("avatar?: { src?: string | null; name?: string; seed?: string }")
    expect(source).toContain('v-if="currentOption?.avatar"')
    expect(source).toContain('v-if="option.avatar"')
    expect(source).toContain('v-else-if="triggerIcon !== undefined"')
    expect(source).toContain('v-else-if="option.icon !== undefined"')
  })
})
