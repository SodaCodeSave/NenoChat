import { describe, expect, it } from 'vitest'
import source from './SettingOptionPreview.vue?raw'

describe('SettingOptionPreview', () => {
  it('十种样式项各有独立预览分支', () => {
    for (const kind of [
      'theme',
      'accent',
      'font',
      'navLabels',
      'avatarPosition',
      'conversationActive',
      'messageStyle',
      'inputStyle',
      'linkDisplay',
      'thinkingAnimation',
    ]) {
      expect(source, kind).toContain(`kind === '${kind}'`)
    }
  })

  it('主题预设画目标明暗，不跟随当前主题', () => {
    expect(source).toContain("value === 'dark' ? '#151515' : '#fcfcfb'")
    expect(source).toContain("value === 'system' ? 24 : 48")
  })

  it('其余预览跟随当前主题变量，深浅色切换后自动更新', () => {
    for (const variable of ['surface', 'border', 'rail', 'selected', 'muted', 'accent', 'text-strong']) {
      expect(source, variable).toContain(`var(--${variable})`)
    }
  })

  it('主题色预设能覆盖预览里的主色', () => {
    expect(source).toContain(":fill=\"color || 'var(--accent)'\"")
  })

  it('字体预览四档各有字体栈', () => {
    for (const font of ['sans', 'serif', 'kai', 'custom']) {
      expect(source, font).toContain(`${font}: `)
    }
    expect(source).toContain('var(--font-user, system-ui)')
  })

  it('预览对读屏隐藏，选项文字仍由按钮本身朗读', () => {
    expect(source).toContain('aria-hidden="true"')
    expect(source).toContain('focusable="false"')
  })
})
