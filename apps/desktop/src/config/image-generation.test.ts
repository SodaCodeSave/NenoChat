import { IMAGE_PRESETS } from '@nenochat/shared'
import { describe, expect, it } from 'vitest'
import { imagePresetIcon, imageProviderIcon } from './image-generation'

describe('图像生成图标', () => {
  it('每个协议预设都有品牌图标', () => {
    for (const preset of IMAGE_PRESETS) {
      expect(imagePresetIcon(preset.id), preset.id).toContain('<svg')
    }
  })

  it('已有 AI 服务商按名称匹配图标，匹配不到返回 null', () => {
    expect(imageProviderIcon('OpenAI')).toContain('<svg')
    expect(imageProviderIcon('DeepSeek')).toContain('<svg')
    expect(imageProviderIcon('我的自建服务')).toBeNull()
  })
})
