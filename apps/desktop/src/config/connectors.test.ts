import { describe, expect, it } from 'vitest'
import { CONNECTOR_PRESETS, filterConnectorPresets } from './connectors'

describe('连接器预置', () => {
  it('每个预置都有能力标签，供卡片展示与搜索命中', () => {
    for (const preset of CONNECTOR_PRESETS) {
      expect(preset.tags.length, preset.label).toBeGreaterThan(0)
      for (const tag of preset.tags) {
        expect(tag.trim().length, preset.label).toBeGreaterThan(0)
      }
    }
  })

  it('同一连接器的标签不重复', () => {
    for (const preset of CONNECTOR_PRESETS) {
      expect(new Set(preset.tags).size, preset.label).toBe(preset.tags.length)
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
    expect(voice.map((preset) => preset.type)).toEqual(['mimo_tts'])
  })

  it('多个关键词需要同时命中', () => {
    expect(filterConnectorPresets(CONNECTOR_PRESETS, '搜索 正文')).toHaveLength(1)
    expect(filterConnectorPresets(CONNECTOR_PRESETS, '搜索 天气')).toHaveLength(0)
  })

  it('没有命中时返回空数组', () => {
    expect(filterConnectorPresets(CONNECTOR_PRESETS, '不存在的连接器')).toEqual([])
  })
})
