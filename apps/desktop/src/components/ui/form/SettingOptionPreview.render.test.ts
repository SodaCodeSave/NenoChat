import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vitest'
import SettingOptionPreview, { type SettingPreviewKind } from './SettingOptionPreview.vue'

const cases: { kind: SettingPreviewKind; value: string | boolean }[] = [
  { kind: 'theme', value: 'light' },
  { kind: 'theme', value: 'dark' },
  { kind: 'theme', value: 'system' },
  { kind: 'accent', value: 'claude' },
  { kind: 'font', value: 'serif' },
  { kind: 'navLabels', value: true },
  { kind: 'avatarPosition', value: 'bottom' },
  { kind: 'messageStyle', value: 'qq' },
  { kind: 'inputStyle', value: 'capsule' },
  { kind: 'linkDisplay', value: 'card' },
]

async function render(kind: SettingPreviewKind, value: string | boolean): Promise<string> {
  return renderToString(
    createSSRApp({
      render: () => h(SettingOptionPreview, { kind, value }),
    }),
  )
}

describe('SettingOptionPreview 真实渲染', () => {
  it.each(cases)('$kind / $value 输出可显示的缩略图', async ({ kind, value }) => {
    const html = await render(kind, value)
    expect(html).toContain('<svg')
    expect(html).toMatch(/viewbox="0 0 48 30"/i)
    expect(html).toContain('aria-hidden="true"')
    expect(html.length).toBeGreaterThan(200)
  })

  it('不同选项渲染出不同图形', async () => {
    const light = await render('theme', 'light')
    const dark = await render('theme', 'dark')
    const capsule = await render('inputStyle', 'capsule')
    const classic = await render('inputStyle', 'classic')
    expect(light).not.toBe(dark)
    expect(capsule).not.toBe(classic)
  })
})
