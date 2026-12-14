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
  it('七组分段控件都带缩略图', () => {
    for (const kind of [
      'theme',
      'font',
      'avatarPosition',
      'conversationActive',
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
    expect(source).toMatch(/accent\.key === 'mono'\s*\?\s*'var\(--text-strong\)'/)
  })

  it('新增配色与自定义档都在色板里', () => {
    for (const [key, label] of [
      ['teal', '青碧'],
      ['crimson', '朱砂'],
      ['amber', '琥珀'],
      ['slate', '石墨蓝'],
      ['indigo', '靛蓝'],
      ['lime', '青柠'],
      ['manual', '自定义'],
    ]) {
      expect(source, key).toContain(`{ key: '${key}', label: '${label}'`)
    }
  })

  it('自定义档提供取色器与 HEX 输入，非法输入不打断键入', () => {
    expect(source).toContain('v-if="ui.accent === \'manual\'"')
    expect(source).toContain('type="color"')
    expect(source).toContain(':model-value="hexDraft"')
    expect(source).toContain('@update:model-value="onHexInput"')
    expect(source).toContain('ui.setAccentManual(next)')
  })

  it('每个缩略图按当前选项值渲染', () => {
    expect(source).toContain(':value="String(option.value)"')
    expect(source).toContain(':value="accent.key"')
  })
})

describe('AppearanceSettings 设备适配', () => {
  it('头像位置只在有侧边栏的设备显示', () => {
    expect(source).toContain(
      '<SettingRow v-if="!ui.isMobile" label="头像位置"',
    )
  })

  it('发送方式设置项对所有设备保留', () => {
    expect(source).toContain('label="发送方式"')
    expect(source).toContain(':model-value="ui.sendKey"')
    expect(source).toContain("@update:model-value=\"ui.setSendKey($event as 'enter' | 'ctrl+enter')\"")
  })
})
