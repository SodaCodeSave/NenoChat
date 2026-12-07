import { describe, expect, it } from 'vitest'
import source from './ProactiveSettings.vue?raw'

describe('ProactiveSettings 自动互动', () => {
  it('基础模式用预设进度条选档，高级模式才露出数字输入', () => {
    expect(source).toContain("import PresetSlider from '@/components/ui/form/PresetSlider.vue'")
    expect(source).toContain('const advancedMode = ref(false)')
    // 每个上限都是「滑块 + v-else 数字框」的一对
    const sliders = source.match(/<PresetSlider/g) ?? []
    expect(sliders).toHaveLength(12)
    expect(source.match(/v-if="!advancedMode"/g)).toHaveLength(12)
  })

  it('进度条落库时保留 -1 与 null 的语义', () => {
    expect(source).toContain('function applyCap(key: CapKey, value: string | number | null)')
    expect(source).toContain('const next = typeof value === \'number\' ? value : null')
    expect(source).toContain('void commit({ [key]: next } as Partial<Editable>)')
    // 概率内部存 0-1，滑杆给的是百分比
    expect(source).toContain('function applyChanceCap')
    expect(source).toContain('form.chanceProbability = value / 100')
  })

  it('高级模式开关只管本卡片，不写库也不连带别的卡片', () => {
    expect(source).toContain("import AdvancedModeToggle from '@/components/settings/AdvancedModeToggle.vue'")
    expect(source).toContain('<AdvancedModeToggle :model-value="advancedMode" @update:model-value="advancedMode = $event" />')
    // 展示开关不落库：落库会让 AI 设置页的「高级」跟着一起变
    expect(source).not.toContain('saveSettings({ advancedMode')
    expect(source).not.toContain('saveAdvancedMode')
  })

  it('各项上限两两一行，网格列数保持一致', () => {
    expect(source.match(/sm:grid-cols-2/g)).toHaveLength(3)
    expect(source).not.toContain('sm:grid-cols-3')
  })

  it('档位失效时不把 undefined 传进滑杆', () => {
    expect(source).toContain('form.chanceCooldownMinutes ?? PROACTIVE_DEFAULTS.chanceCooldownMinutes')
    expect(source).toContain('form.groupReplyProbability ?? null')
    expect(source).toContain('form.groupReplyCooldownMinutes ?? null')
  })
})
