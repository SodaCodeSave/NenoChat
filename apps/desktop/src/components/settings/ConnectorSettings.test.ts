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

  it('天气可自定义触发词，留空即每次触发，并可强制每次触发', () => {
    // 网络搜索已独立到 WebSearchSettings，连接器里只剩天气触发词
    expect(source).not.toContain('DEFAULT_SEARCH_KEYWORDS')
    expect(source).toContain('DEFAULT_WEATHER_KEYWORDS')
    expect(source).toContain('id="connector-keywords"')
    expect(source).toContain('v-model="form.keywordAlways"')
    expect(source).toContain('keywords: parseKeywords(keywordText.value)')
    expect(source).toContain('留空就是每次对话都触发')
  })

  it('列表支持搜索，卡片用能力标签替代长句说明', () => {
    expect(source).toContain('v-model="connectorQuery"')
    expect(source).toContain('v-for="(preset, index) in filteredPresets"')
    expect(source).toContain('v-for="tag in preset.tags"')
    expect(source).not.toContain('preset.capability')
  })

  it('功能标签可点击筛选，与搜索词叠加生效', () => {
    expect(source).toContain('v-for="feature in preset.features"')
    expect(source).toContain('@click.stop="toggleFeature(feature)"')
    expect(source).toContain('activeFeature.value')
    expect(source).toContain('清除筛选')
  })

  it('服务端关闭外部连接器时隐藏整个导入区块', () => {
    expect(source).toContain('<div v-if="importEnabled" class="mt-3 rounded-lg border border-dashed')
    expect(source).not.toContain('服务端已关闭外部连接器：导入会被拒绝')
  })

  it('编辑表单在卡片内原地展开，底部不再弹独立窗口', () => {
    expect(source).toContain('v-if="activePreset?.type === preset.type"')
    expect(source).toContain("activePreset?.type === preset.type ? 'sm:col-span-2' : ''")
    expect(source).not.toContain('v-if="activePreset"\n        class="mt-3 space-y-3 rounded-lg')
  })

  it('订阅源管理在 RSSHub 卡片的编辑表单里，订阅源表单在各卡片内展开', () => {
    const rssTemplate = source.indexOf("String(activePreset.type) === 'rsshub'")
    const feedComment = source.indexOf('订阅源：内容只在后台当话题')
    expect(rssTemplate).toBeGreaterThan(-1)
    expect(feedComment).toBeGreaterThan(rssTemplate)
    expect(source).toContain('v-if="feedFormOpen && feedEditingId === feed.id"')
    expect(source).toContain('v-if="feedFormOpen && !feedEditingId"')
    expect(source).not.toContain('<div v-if="feedFormOpen" class="space-y-3 rounded-lg')
  })

  it('B 站连接器支持扫码登录，且保留手动填 Cookie', () => {
    expect(source).toContain('connectorApi.generateBilibiliQr()')
    expect(source).toContain('connectorApi.pollBilibiliQr(key)')
    expect(source).toContain('QRCode.toString(result.url')
    expect(source).toContain('qrTimer = setInterval(() => void pollQr(), 2000)')
    expect(source).toContain('id="connector-cookie"')
    expect(source).toContain('扫码登录')
    // 登录成功后立即刷新列表并收起表单，不要求用户再点保存
    expect(source).toContain('await connectorStore.load(true)')
    expect(source).toContain('Cookie 已自动保存')
  })

  it('扫码弹窗按状态给出扫码、过期与重试引导', () => {
    expect(source).toContain('qrStatus.value === \'expired\'')
    expect(source).toContain('重新获取')
    expect(source).toContain('v-model:open="qrOpen"')
    expect(source).toContain('请用手机 B 站 App 扫码')
  })
})
