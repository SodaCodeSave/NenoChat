import { describe, expect, it } from 'vitest'
import source from './StartupTargetSettings.vue?raw'
import appearance from './sections/AppearanceSettings.vue?raw'

describe('启动页面设置', () => {
  it('用分组下拉框，页面在前 AI 在后', () => {
    expect(source).toContain("group: '页面'")
    expect(source).toContain("group: 'AI'")
    expect(source).toContain(':options="options"')
  })

  it('四个一级页面都在选项里，并按开关裁剪', () => {
    for (const key of ['messages', 'contacts', 'moments', 'world']) {
      expect(source).toContain(`key: '${key}'`)
    }
    expect(source).toContain('if (!ui.roleplayEnabled) return pages')
    expect(source).toContain('if (ui.nenoWorldEnabled)')
  })

  it('AI 选项沿用 IM 那套头像加角色名加会话名', () => {
    expect(source).toContain('ai.personaOf(conversation.id)')
    expect(source).toContain('avatar:')
    expect(source).toContain('persona?.name')
    expect(source).toContain('value: `ai:${conversation.id}`')
  })

  it('哨兵表示沿用上次会话，写入时清掉偏好', () => {
    expect(source).toContain("const DEFAULT_SENTINEL = 'default'")
    expect(source).toContain("ui.setStartupTarget(next === DEFAULT_SENTINEL ? null : next)")
    expect(source).toContain("get: () => ui.startupTarget ?? DEFAULT_SENTINEL")
  })

  it('落到通用外观分区，锚点 id 与设置目录一致', () => {
    expect(source).toContain('id="startup"')
    expect(appearance).toContain('<StartupTargetSettings />')
  })
})
