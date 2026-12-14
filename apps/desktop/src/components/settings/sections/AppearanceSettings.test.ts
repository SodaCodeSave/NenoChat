import { describe, expect, it } from 'vitest'
import source from './AppearanceSettings.vue?raw'

describe('外观设置：阅读与时间', () => {
  it('卡片锚点与目录一致', () => {
    expect(source).toContain('id="reading"')
    expect(source).toContain('icon="clock"')
  })

  it('四个控件都接到 store 的 setter', () => {
    expect(source).toContain('ui.setFontScale(Number($event) as ChatFontScale)')
    expect(source).toContain("ui.setDensity($event as 'cozy' | 'compact')")
    expect(source).toContain('ui.setChatColWidth($event as ChatColWidth)')
    expect(source).toContain('ui.setTimeFormat($event as TimeFormat)')
  })

  it('字号档位与 store 的倍率一一对应', () => {
    for (const value of ['0.9', '1', '1.12', '1.25']) {
      expect(source).toContain(`{ value: '${value}', label:`)
    }
  })

  it('时间格式标注了两种写法的示例，避免用户猜', () => {
    expect(source).toContain('24 小时制（14:05）')
    expect(source).toContain('12 小时制（下午 2:05）')
  })
})

describe('外观设置：快捷键总览', () => {
  it('列出的键都是真实实现的', () => {
    expect(source).toContain('id="shortcuts"')
    expect(source).toContain("keys: [mod, 'K']")
    expect(source).toContain("keys: [mod, 'F']")
    expect(source).toContain("keys: ['Alt', '↑ / ↓']")
    expect(source).toContain("keys: ['Esc']")
  })

  it('发送与换行跟着「发送方式」变，不写死', () => {
    expect(source).toContain('const sendOnEnter = ui.sendKey === \'enter\'')
    expect(source).toContain("keys: sendOnEnter ? ['Enter'] : [mod, 'Enter']")
    expect(source).toContain("keys: sendOnEnter ? ['Shift', 'Enter'] : ['Enter']")
  })
})
