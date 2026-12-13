import { describe, expect, it } from 'vitest'
import source from './AiSettings.vue?raw'
import apiSource from '../../api/ai.ts?raw'

describe('AI 服务商图标与模型导入', () => {
  it('表单支持上传图标与按站点抓取，自定义图标地址随服务商一起保存', () => {
    expect(source).toContain('onIconFileChange')
    expect(source).toContain('fetchFormIcon')
    expect(source).toContain("uploadFile(file, { kind: 'file' })")
    expect(source).toContain('aiApi.fetchProviderFavicon(baseUrl)')
    expect(source).toContain('iconUrl: form.iconUrl ?? null')
    expect(source).toContain('iconUrl: provider.iconUrl ?? null')
  })

  it('服务商列表优先显示自定义图标，模型列表显示家族图标', () => {
    expect(source).toContain('providerIconUrl(provider)')
    expect(source).toContain('modelIcon(entry.model)')
    expect(source).toContain('matchModelIcon')
  })

  it('导入模型列表点击时立即发请求，新建服务商用表单明文预览', () => {
    expect(source).toContain('async function importFormModels')
    expect(source).toContain('aiApi.providerModels(providerId)')
    expect(source).toContain('aiApi.previewModels({ baseUrl, apiKey })')
    expect(source).toContain(':loading="importingModels"')
  })

  it('前端 API 带图标字段与抓取接口', () => {
    expect(apiSource).toContain('iconUrl?: string | null')
    expect(apiSource).toContain("p('/ai/providers/favicon')")
  })
})
