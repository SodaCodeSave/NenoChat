import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import deviceSource from './device.ts?raw'
import mainSource from '../main.ts?raw'

/** CSS 走不了 ?raw（会被当样式模块吃掉），直接读源文件 */
const styles = readFileSync(new URL('../styles/index.css', import.meta.url), 'utf8')

describe('原生壳安全区只算一次', () => {
  it('Android 原生壳打上 data-native-insets 标记', () => {
    expect(deviceSource).toContain('export function markNativeInsets(): void {')
    expect(deviceSource).toContain("if (!isTauri() || platformName() !== 'android') return")
    expect(deviceSource).toContain("document.documentElement.dataset.nativeInsets = 'true'")
    expect(mainSource).toContain('markNativeInsets()')
  })

  it('带标记时把两个安全区变量清零，避免与原生内边距叠加', () => {
    const start = styles.indexOf("html[data-native-insets='true'] {")
    expect(start, '缺少 html[data-native-insets] 规则').toBeGreaterThan(-1)
    const block = styles.slice(start, styles.indexOf('}', start))
    expect(block).toContain('--safe-top: 0px')
    expect(block).toContain('--safe-bottom: 0px')
  })

  it('默认仍是 env() 兜底，iOS 与浏览器不受影响', () => {
    expect(styles).toContain('--safe-top: env(safe-area-inset-top, 0px)')
    expect(styles).toContain('--safe-bottom: env(safe-area-inset-bottom, 0px)')
  })
})
