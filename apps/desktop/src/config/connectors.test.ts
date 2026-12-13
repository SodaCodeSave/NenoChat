import { describe, expect, it } from 'vitest'
import { CONNECTOR_FEATURES, CONNECTOR_PRESETS, filterConnectorPresets } from './connectors'

describe('连接器预置', () => {
  it('每个预置都有能力标签，供卡片展示与搜索命中', () => {
    for (const preset of CONNECTOR_PRESETS) {
      expect(preset.tags.length, preset.label).toBeGreaterThan(0)
      for (const tag of preset.tags) {
        expect(tag.trim().length, preset.label).toBeGreaterThan(0)
      }
    }
  })

  it('每个预置的功能标签都来自统一常量池', () => {
    for (const preset of CONNECTOR_PRESETS) {
      expect(preset.features.length, preset.label).toBeGreaterThan(0)
      for (const feature of preset.features) {
        expect(CONNECTOR_FEATURES, preset.label).toContain(feature)
      }
    }
  })

  it('功能标签按能力归类', () => {
    const featuresOf = (type: string): string[] =>
      CONNECTOR_PRESETS.find((preset) => preset.type === type)!.features

    expect(featuresOf('deepseek_search')).toEqual(['外部信息获取', '工具调用'])
    expect(featuresOf('heweather')).toEqual(['外部信息获取', '工具调用'])
    expect(featuresOf('bilibili')).toEqual(['外部信息获取', '工具调用'])
    // 语音服务已经独立到「语音生成与识别」设置区，不在连接器列表里
    expect(CONNECTOR_PRESETS.some((preset) => preset.type === 'mimo')).toBe(false)
    // RSS 只供主动消息用，不注册 function calling 工具
    expect(featuresOf('rsshub')).toEqual(['外部信息获取'])
  })

  it('同一连接器的标签不重复', () => {
    for (const preset of CONNECTOR_PRESETS) {
      expect(new Set(preset.tags).size, preset.label).toBe(preset.tags.length)
      expect(new Set(preset.features).size, preset.label).toBe(preset.features.length)
    }
  })

  it('id 与 type 唯一，避免后续扩展时撞车', () => {
    expect(new Set(CONNECTOR_PRESETS.map((preset) => preset.id)).size).toBe(CONNECTOR_PRESETS.length)
    expect(new Set(CONNECTOR_PRESETS.map((preset) => preset.type)).size).toBe(
      CONNECTOR_PRESETS.length,
    )
  })
})

describe('filterConnectorPresets', () => {
  it('空查询返回全部预置', () => {
    expect(filterConnectorPresets(CONNECTOR_PRESETS, '')).toHaveLength(CONNECTOR_PRESETS.length)
    expect(filterConnectorPresets(CONNECTOR_PRESETS, '   ')).toHaveLength(CONNECTOR_PRESETS.length)
  })

  it('按名称与描述匹配', () => {
    const byName = filterConnectorPresets(CONNECTOR_PRESETS, 'deepseek')
    expect(byName.map((preset) => preset.type)).toEqual(['deepseek_search'])
    const byDescription = filterConnectorPresets(CONNECTOR_PRESETS, '天气')
    expect(byDescription.map((preset) => preset.type)).toEqual(['heweather'])
  })

  it('按能力标签匹配', () => {
    // 字幕转写只出现在 B 站的能力标签里
    const byTag = filterConnectorPresets(CONNECTOR_PRESETS, '字幕')
    expect(byTag.map((preset) => preset.type)).toEqual(['bilibili'])
    const voice = filterConnectorPresets(CONNECTOR_PRESETS, '语音合成')
    expect(voice.map((preset) => preset.type)).toEqual([])
    const asr = filterConnectorPresets(CONNECTOR_PRESETS, '语音转文字')
    expect(asr.map((preset) => preset.type)).toEqual([])
  })

  it('按功能标签过滤，可与搜索词叠加', () => {
    const tools = filterConnectorPresets(CONNECTOR_PRESETS, '', '工具调用')
    expect(tools.map((preset) => preset.type).sort()).toEqual(
      ['bilibili', 'deepseek_search', 'heweather'].sort(),
    )

    const external = filterConnectorPresets(CONNECTOR_PRESETS, '', '外部信息获取')
    expect(external.map((preset) => preset.type).sort()).toEqual(
      ['bilibili', 'deepseek_search', 'heweather', 'rsshub'].sort(),
    )

    // 功能标签 + 关键词同时生效
    const filtered = filterConnectorPresets(CONNECTOR_PRESETS, '天气', '工具调用')
    expect(filtered.map((preset) => preset.type)).toEqual(['heweather'])
    expect(filterConnectorPresets(CONNECTOR_PRESETS, '天气', '文件操作')).toEqual([])
  })

  it('搜索词可以命中功能标签', () => {
    const hit = filterConnectorPresets(CONNECTOR_PRESETS, '文件操作')
    expect(hit).toEqual([])
    const toolHit = filterConnectorPresets(CONNECTOR_PRESETS, '工具调用')
    expect(toolHit).toHaveLength(3)
  })

  it('多个关键词需要同时命中', () => {
    expect(filterConnectorPresets(CONNECTOR_PRESETS, '搜索 正文')).toHaveLength(1)
    expect(filterConnectorPresets(CONNECTOR_PRESETS, '搜索 天气')).toHaveLength(0)
  })

  it('没有命中时返回空数组', () => {
    expect(filterConnectorPresets(CONNECTOR_PRESETS, '不存在的连接器')).toEqual([])
  })
})
