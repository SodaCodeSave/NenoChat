// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import BetaTag from '@/components/world/BetaTag.vue'
import navRailSource from '@/components/layout/NavRail.vue?raw'

const styles = readFileSync(resolve(process.cwd(), 'src/styles/index.css'), 'utf8')
const host = document.createElement('div')
document.body.appendChild(host)
let app: App | null = null

afterEach(() => {
  app?.unmount()
  app = null
  host.innerHTML = ''
})

function mount(label?: string): void {
  app = createApp({ render: () => h(BetaTag, label ? { label } : {}) })
  app.mount(host)
}

function block(source: string, selector: string): string {
  const start = source.indexOf(`${selector} {`)
  return start === -1 ? '' : source.slice(start, source.indexOf('}', start))
}

function value(source: string, name: string): string {
  return new RegExp(`--${name}: (#[0-9a-fA-F]{6})`).exec(source)?.[1] ?? ''
}

function luminance(hex: string): number {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

describe('NenoWorld Beta 角标', () => {
  it('默认显示 Beta，也支持自定义文案', async () => {
    mount()
    await nextTick()
    expect(host.textContent).toContain('Beta')

    app?.unmount()
    host.innerHTML = ''
    mount('实验功能')
    await nextTick()
    expect(host.textContent).toContain('实验功能')
  })

  it('角标文字用强调色，不在浅色软底上用反色文字', async () => {
    mount()
    await nextTick()
    const className = host.querySelector('span')?.getAttribute('class') ?? ''
    expect(className).toContain('bg-accent-soft')
    expect(className).toContain('text-accent')
    expect(className).not.toContain('text-accent-text')
  })

  it('导航栏的 β 角标同样用强调色文字', () => {
    const source = navRailSource as string
    const tag = source.slice(source.indexOf('item.beta'))
    expect(tag).toContain('bg-accent-soft')
    expect(tag).toContain('text-accent')
    expect(tag).not.toContain('text-accent-text')
  })

  it('浅色模式下强调色比软底明显更暗，文字能读清', () => {
    const root = block(styles, ':root')
    expect(luminance(value(root, 'accent-soft')) - luminance(value(root, 'accent'))).toBeGreaterThan(60)
  })
})
