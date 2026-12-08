import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import uiStore from '@/stores/ui?raw'
import appearance from '@/components/settings/sections/AppearanceSettings.vue?raw'

/** CSS 走不了 ?raw（会被当样式模块吃掉），直接读源文件 */
const styles = readFileSync(new URL('./index.css', import.meta.url), 'utf8')

function block(source: string, selector: string): string {
  const start = source.indexOf(`${selector} {`)
  if (start === -1) return ''
  return source.slice(start, source.indexOf('}', start))
}

/** sRGB 亮度：只用来比较各层明暗顺序 */
function luminance(hex: string): number {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function value(source: string, name: string): string {
  return new RegExp(`--${name}: (#[0-9a-f]{6})`).exec(source)?.[1] ?? ''
}

describe('Claude 预设', () => {
  it('设置里能选到，色板用品牌陶土橙', () => {
    expect(appearance).toContain("{ key: 'claude', label: 'Claude', color: '#d97757' }")
  })

  it('浅色与深色两档都定义了主色与 soft 底', () => {
    const light = block(styles, ":root[data-accent='claude']")
    const dark = block(styles, ".dark[data-accent='claude']")
    expect(light).toContain('--accent: #d97757')
    expect(light).toContain('--accent-soft:')
    expect(light).toContain('--bubble-own:')
    expect(dark).toContain('--accent: #e08a6b')
    expect(dark).toContain('--accent-soft:')
    expect(dark).toContain('--bubble-own:')
  })

  it('配色不夹带字体，字体由独立的字体档控制', () => {
    expect(styles).not.toMatch(/:root\[data-accent='claude'\]\s*\{[^}]*--font-sans/)
    expect(uiStore).not.toContain("accent.value === 'claude'")
  })
})

describe('背景随主题色染色', () => {
  it('彩色预设各有一套浅色底，Claude 保持中性暖灰', () => {
    for (const key of [
      'blue',
      'violet',
      'green',
      'orange',
      'pink',
      'teal',
      'crimson',
      'amber',
      'slate',
      'indigo',
      'lime',
    ]) {
      const tint = block(styles, `:root:not(.dark)[data-accent='${key}']`)
      expect(tint, key).toContain('--surface:')
      expect(tint, key).toContain('--rail:')
      expect(tint, key).toContain('--selected:')
    }
    // Claude 沿用 :root 那套暖灰，自己不再覆盖底色
    expect(block(styles, ":root[data-accent='claude']")).not.toContain('--surface')
  })

  it('染色只在浅色生效，深色底维持中性', () => {
    const tinted = styles.match(
      /:root:not\(\.dark\)\[data-accent='(?:blue|violet|green|orange|pink|teal|crimson|amber|slate|indigo|lime)'\]/g,
    )
    expect(tinted).toHaveLength(11)
    // 深色块里不许出现底色覆盖，否则会把染色漏进暗色
    for (const key of [
      'blue',
      'violet',
      'green',
      'orange',
      'pink',
      'teal',
      'crimson',
      'amber',
      'slate',
      'indigo',
      'lime',
      'claude',
      'custom',
      'manual',
    ]) {
      expect(block(styles, `.dark[data-accent='${key}']`)).not.toContain('--surface')
    }
  })

  it('染色不换明度阶梯：surface 最亮、selected 最暗', () => {
    for (const key of [
      'blue',
      'violet',
      'green',
      'orange',
      'pink',
      'teal',
      'crimson',
      'amber',
      'slate',
      'indigo',
      'lime',
    ]) {
      const tint = block(styles, `:root:not(.dark)[data-accent='${key}']`)
      const surface = value(tint, 'surface')
      const surface2 = value(tint, 'surface-2')
      const surface3 = value(tint, 'surface-3')
      const selected = value(tint, 'selected')
      expect(luminance(surface)).toBeGreaterThan(luminance(surface2))
      expect(luminance(surface2)).toBeGreaterThan(luminance(surface3))
      expect(luminance(surface3)).toBeGreaterThan(luminance(selected))
    }
  })

  it('背景图主题色的底色走内联变量，缺变量时回落到中性', () => {
    const custom = block(styles, ":root:not(.dark)[data-accent='custom']")
    expect(custom).toContain('--surface: var(--surface-custom, #fcfcfb)')
    expect(custom).toContain('--selected: var(--selected-custom, #ddd9d1)')
    expect(uiStore).toContain('function writeAccentVars(')
    expect(uiStore).toContain('`--${key}-${suffix}`')
    expect(uiStore).toContain('surfaceTints(bgAccent)')
  })
})

describe('反色预设', () => {
  it('设置里能选到，色板用当前主题色变量随深浅模式取色', () => {
    expect(appearance).toContain("{ key: 'mono', label: '反色', color: 'var(--accent)' }")
  })

  it('浅色档主题色是黑，深色档是白，accent-text 跟着翻转', () => {
    const light = block(styles, ":root[data-accent='mono']")
    const dark = block(styles, ".dark[data-accent='mono']")
    expect(light).toContain('--accent: #16160f')
    expect(light).toContain('--accent-text: #fcfcfb')
    expect(dark).toContain('--accent: #f2f0ea')
    expect(dark).toContain('--accent-text: #16160f')
    expect(luminance(value(light, 'accent'))).toBeLessThan(80)
    expect(luminance(value(dark, 'accent'))).toBeGreaterThan(200)
  })

  it('两档都有 soft 底与气泡底，深色 soft 底比画布亮', () => {
    const light = block(styles, ":root[data-accent='mono']")
    const dark = block(styles, ".dark[data-accent='mono']")
    expect(light).toContain('--accent-soft:')
    expect(light).toContain('--bubble-own:')
    expect(dark).toContain('--accent-soft:')
    expect(dark).toContain('--bubble-own:')
    const styles2 = readFileSync(new URL('./index.css', import.meta.url), 'utf8')
    const darkSurface = value(block(styles2, '.dark'), 'surface')
    expect(luminance(value(dark, 'accent-soft'))).toBeGreaterThan(luminance(darkSurface))
  })

  it('底色换成纯中性灰：R=G=B 不带暖调，且不参与彩色染色', () => {
    const light = block(styles, ":root:not(.dark)[data-accent='mono']")
    const dark = block(styles, ".dark[data-accent='mono']")
    const isNeutral = (hex: string) => hex.slice(1, 3) === hex.slice(3, 5) && hex.slice(3, 5) === hex.slice(5, 7)
    for (const name of ['surface', 'surface-2', 'surface-3', 'selected']) {
      expect(isNeutral(value(light, name)), `light --${name}`).toBe(true)
    }
    expect(isNeutral(value(dark, 'selected')), 'dark --selected').toBe(true)
  })

  it('浅色底色变量只写在 :not(.dark) 档，防止漏进深色把页面变白', () => {
    // :root[data-accent] 在深色下同样命中且优先级高于 .dark，底色写进去会覆盖深色画布
    expect(block(styles, ":root[data-accent='mono']")).not.toMatch(/--surface|--rail|--selected|--border|--field-ring/)
    expect(block(styles, ".dark[data-accent='mono']")).not.toContain('--surface:')
  })

  it('中性灰保持明度阶梯：surface 最亮、selected 最暗', () => {
    const light = block(styles, ":root:not(.dark)[data-accent='mono']")
    const surface = value(light, 'surface')
    const surface2 = value(light, 'surface-2')
    const surface3 = value(light, 'surface-3')
    const selected = value(light, 'selected')
    expect(luminance(surface)).toBeGreaterThan(luminance(surface2))
    expect(luminance(surface2)).toBeGreaterThan(luminance(surface3))
    expect(luminance(surface3)).toBeGreaterThan(luminance(selected))
  })
})

describe('新增配色预设', () => {
  const presets = [
    { key: 'teal', light: '#0d9488', dark: '#2dd4bf' },
    { key: 'crimson', light: '#d92d20', dark: '#f87171' },
    { key: 'amber', light: '#c2740a', dark: '#e5a23c' },
    { key: 'slate', light: '#52637a', dark: '#94a3b8' },
    { key: 'indigo', light: '#4f46e5', dark: '#818cf8' },
    { key: 'lime', light: '#65a30d', dark: '#a3e635' },
  ]

  it('六套都有浅深两档主色、soft 底与气泡底', () => {
    for (const { key, light, dark } of presets) {
      const l = block(styles, `:root[data-accent='${key}']`)
      const d = block(styles, `.dark[data-accent='${key}']`)
      expect(l, key).toContain(`--accent: ${light}`)
      expect(l, key).toContain('--accent-soft:')
      expect(l, key).toContain('--bubble-own:')
      expect(d, key).toContain(`--accent: ${dark}`)
      expect(d, key).toContain('--accent-soft:')
      expect(d, key).toContain('--bubble-own:')
      expect(d, key).not.toContain('--surface')
    }
  })

  it('深色档主色比浅色档亮，保证暗底上可读', () => {
    for (const { key, light, dark } of presets) {
      expect(luminance(dark), key).toBeGreaterThan(luminance(light))
    }
  })
})

describe('手动自定义主题色', () => {
  it('与随背景档分开，用独立的 -manual 内联变量', () => {
    const light = block(styles, ":root[data-accent='manual']")
    const dark = block(styles, ".dark[data-accent='manual']")
    expect(light).toContain('--accent: var(--accent-manual,')
    expect(light).toContain('--bubble-own: var(--accent-soft-manual,')
    expect(dark).toContain('--accent: var(--accent-manual-dark,')
    expect(dark).toContain('--bubble-own: var(--accent-soft-manual-dark,')
    expect(dark).not.toContain('--surface')
  })

  it('浅色染色走内联变量，缺变量时回落到中性暖灰', () => {
    const tint = block(styles, ":root:not(.dark)[data-accent='manual']")
    expect(tint).toContain('--surface: var(--surface-manual, #fcfcfb)')
    expect(tint).toContain('--selected: var(--selected-manual, #ddd9d1)')
  })

  it('store 提供 HEX 设置入口，非法色值不写入', () => {
    expect(uiStore).toContain('const ACCENT_MANUAL_KEY')
    expect(uiStore).toContain('function setAccentManual(next: string): void')
    expect(uiStore).toContain('const normalized = normalizeHex(next)')
    expect(uiStore).toContain("accent.value === 'manual'")
  })
})

describe('accent 底色上的文字对比度', () => {
  /** 递归收集目录下所有 .vue 源码 */
  function collectVue(dir: URL): string[] {
    const out: string[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const child = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, dir)
      if (entry.isDirectory()) out.push(...collectVue(child))
      else if (entry.name.endsWith('.vue')) out.push(readFileSync(child, 'utf8'))
    }
    return out
  }

  it('bg-accent 的类串里不许再硬编码 text-white，统一走 text-accent-text', () => {
    const sources = [
      ...collectVue(new URL('../components/', import.meta.url)),
      ...collectVue(new URL('../views/', import.meta.url)),
    ]
    for (const source of sources) {
      // 按单引号类串切片，避免三元分支里不同元素的类被拼到一起误报
      const classStrings = source.match(/'[^']*'/g) ?? []
      for (const cls of classStrings) {
        if (/bg-accent(?![-\w])/.test(cls)) {
          expect(cls, cls).not.toMatch(/text-white(?![-\w])/)
        }
      }
    }
  })
})

describe('字体档', () => {
  it('每个预设有自己的字体栈，全部走系统字体', () => {
    const serif = block(styles, ":root[data-font='serif']")
    expect(serif).toContain('Georgia')
    expect(serif).toContain('Songti SC')
    expect(serif).toContain('SimSun')

    const kai = block(styles, ":root[data-font='kai']")
    expect(kai).toContain('KaiTi')
    expect(kai).toContain('楷体')

    expect(styles).not.toMatch(/@font-face/)
    expect(styles).not.toMatch(/\.woff2?/)
  })

  it('自定义档读 --font-user，没填时回落到系统无衬线', () => {
    const custom = block(styles, ":root[data-font='custom']")
    expect(custom).toContain('var(--font-user')
    expect(custom).toContain('sans-serif')
  })

  it('applyTheme 把预设写到 data-font，把自定义字族写到 --font-user', () => {
    expect(uiStore).toContain('root.dataset.font = fontPreset.value')
    expect(uiStore).toContain("root.style.setProperty('--font-user', fontCustom.value)")
    expect(uiStore).toContain('function setFontPreset(next: FontPreset): void')
    expect(uiStore).toContain('function setFontCustom(next: string): void')
  })

  it('自定义字族会剥掉打断声明的字符，但保留字体名需要的引号', () => {
    expect(uiStore).toContain('function sanitizeFontFamily(raw: string): string')
    expect(uiStore).toMatch(/sanitizeFontFamily[\s\S]*?replace\(\/\[\\u0000-\\u001f;\{\}<>\]\/g, ''\)/)
  })

  it('body 读的是 --font-sans 变量，覆盖后全站生效', () => {
    expect(styles).toMatch(/body\s*\{[^}]*font-family: var\(--font-sans\)/)
  })
})

describe('字体设置项', () => {
  it('四个预设加自定义输入框', () => {
    for (const label of ['无衬线', '衬线', '楷体', '自定义']) {
      expect(appearance).toContain(`label: '${label}'`)
    }
    expect(appearance).toContain("v-if=\"ui.fontPreset === 'custom'\"")
    expect(appearance).toContain(':model-value="ui.fontCustom"')
    expect(appearance).toContain('@update:model-value="ui.setFontCustom"')
  })
})
