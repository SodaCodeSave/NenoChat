import { describe, expect, it } from 'vitest'
import {
  MAX_IMAGE_MARKERS,
  extractImageMarkers,
  stripImageMarkers,
  renderImageBlock,
} from './image-markers'

describe('image-markers', () => {
  it('解析标记并剥离正文，保留多余文字', () => {
    const result = extractImageMarkers('好，先来一张。[[image:一只橘猫坐在窗边]] 画好了叫我。')
    expect(result.prompts).toEqual(['一只橘猫坐在窗边'])
    expect(result.text).toBe('好，先来一张。 画好了叫我。')
  })

  it('忽略空标记，最多取上限张', () => {
    const markers = Array.from({ length: MAX_IMAGE_MARKERS + 2 }, (_, i) => `[[image:第${i + 1}张]]`)
    const result = extractImageMarkers(`${markers.join(' ')} [[image:  ]]`)
    expect(result.prompts).toHaveLength(MAX_IMAGE_MARKERS)
    expect(result.prompts[0]).toBe('第1张')
    expect(result.text).not.toContain('image:')
  })

  it('没有标记时原样返回正文', () => {
    const result = extractImageMarkers('普通回复')
    expect(result.prompts).toEqual([])
    expect(result.text).toBe('普通回复')
  })

  it('剥离标记用于流式气泡展示', () => {
    expect(stripImageMarkers('甲[[image:风景]]乙')).toBe('甲 乙')
  })

  it('提示词说明块按关键词与强制开关给出正确触发描述', () => {
    expect(renderImageBlock(['画图'])).toContain('当对方的话里出现这些词：画图')
    expect(renderImageBlock([], false)).toContain('对方要求画图时')
    expect(renderImageBlock(['画图'], true)).toContain('对方要求画图时')
    expect(renderImageBlock(['画图'])).toContain('[[image:画面描述]]')
  })
})
