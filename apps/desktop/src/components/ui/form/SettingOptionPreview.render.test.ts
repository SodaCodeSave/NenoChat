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
  { kind: 'thinkingAnimation', value: 'wave' },
  { kind: 'thinkingAnimation', value: 'dots' },
  { kind: 'thinkingAnimation', value: 'particles' },
  { kind: 'thinkingAnimation', value: 'matrix' },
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

  it('扁平流式保留头像与名字，不加气泡底色', async () => {
    const discord = await render('messageStyle', 'discord')
    expect(discord).toContain('<circle')
    expect(discord).toContain('fill="var(--text-strong)"')
    expect(discord).not.toContain('rx="3" fill="var(--surface-2)"')
  })

  it('简洁对话不画头像与身份信息，只有自己的消息有气泡', async () => {
    const simple = await render('messageStyle', 'simple')
    expect(simple).not.toContain('<circle')
    expect(simple).not.toContain('fill="var(--muted)"')
    expect(simple).toContain('height="7" rx="3" fill="var(--accent)"')
  })

  it('经典输入框比胶囊高，下方还有工具行', async () => {
    const classic = await render('inputStyle', 'classic')
    const capsule = await render('inputStyle', 'capsule')
    expect(classic).toContain('height="17" rx="3"')
    expect(classic).toContain('cy="24"')
    expect(capsule).toContain('height="12" rx="6"')
  })

  it('logo 加标题是单行内联', async () => {
    const logo = await render('linkDisplay', 'logo')
    expect(logo).not.toContain('y="19"')
    expect(logo).toContain('fill="var(--accent)" opacity="0.75"')
  })

  it('四套思考动画缩略图各不相同', async () => {
    const wave = await render('thinkingAnimation', 'wave')
    const dots = await render('thinkingAnimation', 'dots')
    const particles = await render('thinkingAnimation', 'particles')
    const matrix = await render('thinkingAnimation', 'matrix')
    expect(new Set([wave, dots, particles, matrix]).size).toBe(4)
    expect(wave).toContain('height="13" rx="1"')
    expect(dots).toContain('<circle')
    expect(particles).toContain('cx="24" cy="9"')
    expect(matrix).toContain('rx="0.5"')
  })
})
