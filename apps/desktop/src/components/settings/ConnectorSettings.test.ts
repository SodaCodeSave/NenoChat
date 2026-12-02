import { describe, expect, it } from 'vitest'
import source from './ConnectorSettings.vue?raw'

describe('ConnectorSettings', () => {
  it('和风天气经纬度允许小数输入', () => {
    // NumberInput 默认 integer: true 会把输入取整，经纬度必须显式放开小数
    expect(source).toContain(
      '<NumberInput id="connector-latitude" v-model="form.latitude" :integer="false" :min="-90" :max="90" />',
    )
    expect(source).toContain(
      '<NumberInput id="connector-longitude" v-model="form.longitude" :integer="false" :min="-180" :max="180" />',
    )
  })

  it('调用方式默认工具模式，老配置按 mode 字段还原', () => {
    expect(source).toContain("mode: 'tool' as 'tool' | 'keyword'")
    expect(source).toContain('<Select id="connector-mode" v-model="form.mode" :options="MODE_OPTIONS" />')
    expect(source).toContain("existing?.config.mode === 'keyword' ? 'keyword' : 'tool'")
  })

  it('关键词模式专属的自动注入开关只在 keyword 下展示', () => {
    // 天气注入与语音概率/标记属于关键词模式，工具模式下由 function calling 承担
    expect(source).toContain(`v-if="form.mode === 'keyword'"`)
    expect(source).not.toContain('weatherTool')
  })

  it('列表支持搜索，卡片用能力标签替代长句说明', () => {
    expect(source).toContain('v-model="connectorQuery"')
    expect(source).toContain('v-for="preset in filteredPresets"')
    expect(source).toContain('v-for="tag in preset.tags"')
    expect(source).not.toContain('preset.capability')
  })

  it('功能标签可点击筛选，与搜索词叠加生效', () => {
    expect(source).toContain('v-for="feature in preset.features"')
    expect(source).toContain('@click.stop="toggleFeature(feature)"')
    expect(source).toContain('activeFeature.value')
    expect(source).toContain('清除筛选')
  })
})
