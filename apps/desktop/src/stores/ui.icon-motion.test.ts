import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import source from './ui.ts?raw'
import appearanceSource from '@/components/settings/sections/AppearanceSettings.vue?raw'

const cssSource = readFileSync(new URL('../styles/index.css', import.meta.url), 'utf8')
const normalizedSource = source.replace(/\r\n/g, '\n')

describe('图标动效偏好', () => {
  it('ui store 提供幅度与时长的本地持久化，默认均为标准档', () => {
    expect(source).toContain("const ICON_MOTION_AMOUNT_KEY = 'nenochat.iconMotionAmount'")
    expect(source).toContain("const ICON_MOTION_DURATION_KEY = 'nenochat.iconMotionDuration'")
    expect(source).toContain("export type IconMotionAmount = 'subtle' | 'normal' | 'bold'")
    expect(source).toContain("export type IconMotionDuration = 'fast' | 'normal' | 'slow'")
    expect(normalizedSource).toContain('ICON_MOTION_AMOUNTS, \'normal\'')
    expect(normalizedSource).toContain('ICON_MOTION_DURATIONS, \'normal\'')
    expect(source).toContain('setIconMotionAmount')
    expect(source).toContain('setIconMotionDuration')
    expect(source).toContain('localStorage.setItem(ICON_MOTION_AMOUNT_KEY, next)')
    expect(source).toContain('localStorage.setItem(ICON_MOTION_DURATION_KEY, next)')
  })

  it('档位写入 CSS 变量，动效关键帧读取这些变量', () => {
    for (const variable of [
      '--icon-pop',
      '--icon-dip',
      '--icon-turn',
      '--icon-slide',
      '--icon-motion-time',
    ]) {
      expect(source).toContain(`root.style.setProperty('${variable}'`)
      expect(cssSource).toContain(`  ${variable}:`)
    }
    expect(normalizedSource).toContain('const ICON_MOTION_AMOUNT_VARS')
    expect(normalizedSource).toContain('const ICON_MOTION_DURATION_MS')
    expect(cssSource).toContain('icon-nudge-rotate var(--icon-motion-time)')
    expect(cssSource).toMatch(/@keyframes icon-nudge-scale\s*\{[\s\S]*?scale\(var\(--icon-pop\)\)/)
    expect(cssSource).toMatch(/@keyframes icon-nudge-slide-left\s*\{[\s\S]*?var\(--icon-slide\)/)
  })

  it('外观设置的动效卡片提供幅度与时间三档选择器', () => {
    expect(appearanceSource).toContain('label="图标动效幅度"')
    expect(appearanceSource).toContain(':model-value="ui.iconMotionAmount"')
    expect(appearanceSource).toContain('@update:model-value="ui.setIconMotionAmount($event as IconMotionAmount)"')
    expect(appearanceSource).toContain("label: '克制'")
    expect(appearanceSource).toContain("label: '大胆'")
    expect(appearanceSource).toContain('label="图标动效时间"')
    expect(appearanceSource).toContain(':model-value="ui.iconMotionDuration"')
    expect(appearanceSource).toContain('@update:model-value="ui.setIconMotionDuration($event as IconMotionDuration)"')
    expect(appearanceSource).toContain("label: '快'")
    expect(appearanceSource).toContain("label: '慢'")
  })
})
