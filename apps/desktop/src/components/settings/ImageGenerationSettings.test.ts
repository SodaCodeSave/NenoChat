import { describe, expect, it } from 'vitest'
import source from './ImageGenerationSettings.vue?raw'

describe('ImageGenerationSettings', () => {
  it('服务商与自定义地址二选一，切换只渲染对应字段', () => {
    expect(source).toContain(`v-if="form.mode === 'provider'"`)
    expect(source).toContain(`v-else`)
    expect(source).toContain('id="image-provider"')
    expect(source).toContain('id="image-base"')
    expect(source).toContain('id="image-key"')
  })

  it('图像模型名单独填写，尺寸质量固定不走模型参数', () => {
    expect(source).toContain('id="image-model"')
    expect(source).toContain('id="image-size"')
    expect(source).toContain('id="image-quality"')
    expect(source).toContain('工具默认只让模型传画面描述（prompt）')
  })

  it('外貌开关与默认策略可配置，关闭时不暴露参数', () => {
    expect(source).toContain('id="image-appearance-default"')
    expect(source).toContain('v-if="form.appearanceEnabled"')
    expect(source).toContain('v-model="form.appearanceEnabled"')
    expect(source).toContain('appearanceEnabled: form.value.appearanceEnabled')
    expect(source).toContain("value: 'include'")
    expect(source).toContain("value: 'exclude'")
  })

  it('协议预设切换时填入该预设的默认地址、模型与尺寸', () => {
    expect(source).toContain('id="image-preset"')
    expect(source).toContain('@update:model-value="onPresetChange"')
    expect(source).toContain('form.value.baseUrl = preset.baseUrl')
    expect(source).toContain('form.value.model = preset.model')
    expect(source).toContain('form.value.size = preset.sizes[0]')
    expect(source).toContain('currentPreset.supportsQuality')
  })

  it('密钥留空沿用旧值，回显掩码', () => {
    expect(source).toContain('savedMaskedKey')
    expect(source).toContain('留空表示不修改')
  })

  it('协议预设与服务商下拉框都带品牌图标', () => {
    expect(source).toContain('imagePresetIcon(preset.id)')
    expect(source).toContain('imageProviderIcon(item.name)')
    expect(source).toContain(':trigger-icon="imagePresetIcon(form.preset)"')
    expect(source).toContain(':trigger-icon="imageProviderIcon(')
  })

  it('保存与测试连接是两个独立动作', () => {
    expect(source).toContain('@click="save"')
    expect(source).toContain('@click="test"')
    expect(source).toContain('测试连接')
  })

  it('工具模式与伪工具模式二选一，伪工具专属配置只在 keyword 下展示', () => {
    expect(source).toContain('id="image-trigger-mode"')
    expect(source).toContain("v-if=\"form.triggerMode === 'keyword'\"")
    expect(source).toContain('id="image-keywords"')
    expect(source).toContain('v-model="form.keywordAlways"')
    expect(source).toContain('triggerMode: form.value.triggerMode')
    expect(source).toContain('keywords,')
  })

  it('预填内置触发词，留空表示每次注入且有恢复默认入口', () => {
    expect(source).toContain('DEFAULT_IMAGE_KEYWORDS')
    expect(source).toContain('function restoreDefaultKeywords()')
    expect(source).toContain('留空就是每次对话都注入生图说明')
  })

  it('接口配置按基本设置、外貌、接口分组展示', () => {
    expect(source).toContain('基本设置')
    expect(source).toContain('角色外貌')
    expect(source).toContain('接口配置')
  })

  it('网格揭示动画可开关，保存时写入设置并展示 Rare UI 署名', () => {
    expect(source).toContain('v-model="form.revealAnimation"')
    expect(source).toContain('revealAnimation: settings.revealAnimation')
    expect(source).toContain('revealAnimation: form.value.revealAnimation')
    expect(source).toContain('生成动画')
    expect(source).toContain('https://www.rareui.com/components/gridreveal')
  })
})
