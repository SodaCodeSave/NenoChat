import { describe, expect, it } from 'vitest'
import schemaSource from '../../../../packages/shared/src/schemas/settings.ts?raw'
import uiSource from './ui.ts?raw'
import authSource from './auth.ts?raw'

/**
 * 外观偏好既要在本地立刻生效，又要跟账号走：
 * 首页首帧读 localStorage 镜像，登录后以服务端值为准覆盖。
 */
describe('外观偏好同步', () => {
  it('服务端接受外观字段', () => {
    expect(schemaSource).toContain("theme: z.enum(['light', 'dark', 'system']).optional()")
    expect(schemaSource).toContain("sendKey: z.enum(['enter', 'ctrl+enter']).optional()")
    expect(schemaSource).toContain('reduceMotion: z.boolean().optional()')
    expect(schemaSource).toContain('accent: z.string().max(32).optional()')
  })

  it('主题、主题色、减少动效切换后回写服务端', () => {
    expect(uiSource).toMatch(/function setTheme[\s\S]*?queueSettingsPatch\(\{ theme: next \}\)/)
    expect(uiSource).toMatch(/function setAccent[\s\S]*?queueSettingsPatch\(\{ accent: next \}\)/)
    expect(uiSource).toMatch(/function setReduceMotion[\s\S]*?queueSettingsPatch\(\{ reduceMotion: next \}\)/)
  })

  it('发送方式只在桌面回写', () => {
    expect(uiSource).toMatch(/if \(!isMobile\.value\) queueSettingsPatch\(\{ sendKey: next \}\)/)
  })

  it('连点色板只发最后一次 PATCH', () => {
    expect(uiSource).toMatch(/pendingSettingsPatch = \{ \.\.\.pendingSettingsPatch, \.\.\.patch \}/)
    expect(uiSource).toMatch(/settingsPatchTimer = setTimeout\(\(\) => \{[\s\S]*?settingsApi\.update\(body\)/)
  })

  it('服务端下发时直接赋值，不再触发一次回写', () => {
    expect(uiSource).toMatch(
      /function applyServerSettings[\s\S]*?sendKey\.value = settings\.sendKey[\s\S]*?reduceMotion\.value = settings\.reduceMotion/,
    )
  })

  it('登录拉到用户资料就应用服务端外观并覆盖背景', () => {
    expect(authSource).toMatch(/ui\.applyServerSettings\(me\.settings\)/)
    expect(authSource).toMatch(/ui\.applyServerBackground\(me\.settings\)/)
  })
})
