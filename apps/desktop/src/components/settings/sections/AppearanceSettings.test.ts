import { describe, expect, it } from 'vitest'
import source from './AppearanceSettings.vue?raw'

describe('AppearanceSettings 聊天背景', () => {
  it('模板里渲染隐藏的文件选择框，上传按钮才能唤起选择器', () => {
    // 回归：pick() 走 input.value?.click()，漏渲染 input 时点击会静默无反应
    expect(source).toContain('<input ref="input" type="file" accept="image/*"')
    expect(source).toContain('@change="onChange"')
  })

  it('上传走 kind=background，并在本地提取主色后随设置同步', () => {
    expect(source).toContain("kind: 'background'")
    expect(source).toContain('extractDominantColor(file)')
    expect(source).toContain('settingsApi.update({ chatBgUrl: attachment.url, chatBgAccent: accent })')
    expect(source).toContain('ui.setChatBackground(settings.chatBgUrl, settings.chatBgAccent)')
  })

  it('移除背景把 URL 与主色一并置空', () => {
    expect(source).toContain('settingsApi.update({ chatBgUrl: null, chatBgAccent: null })')
    expect(source).toContain('ui.setChatBackground(null, null)')
  })
})

describe('AppearanceSettings 样式预览', () => {
  it('六组分段控件都带缩略图', () => {
    for (const kind of [
      'theme',
      'font',
      'avatarPosition',
      'messageStyle',
      'inputStyle',
      'linkDisplay',
    ]) {
      expect(source, kind).toContain(`kind="${kind}"`)
    }
  })

  it('主题色与菜单文字开关也带缩略图', () => {
    expect(source).toContain('kind="accent"')
    expect(source).toContain('kind="navLabels"')
    expect(source).toContain(':value="ui.showNavLabels"')
  })

  it('反色预设的预览取当前文字色', () => {
    expect(source).toContain("accent.key === 'mono' ? 'var(--text-strong)' : accent.color")
  })

  it('每个缩略图按当前选项值渲染', () => {
    expect(source).toContain(':value="String(option.value)"')
    expect(source).toContain(':value="accent.key"')
  })
})
