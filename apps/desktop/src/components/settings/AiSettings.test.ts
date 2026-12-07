import { describe, expect, it } from 'vitest'
import source from './AiSettings.vue?raw'

describe('AiSettings', () => {
  it('在 AI 服务商卡片顶部展示后台可配置的推广横幅，默认不渲染', () => {
    expect(source).toContain(
      "import ProviderAdBanner from '@/components/settings/ProviderAdBanner.vue'",
    )
    expect(source).toContain('<ProviderAdBanner v-if="serverAi?.ad" :ad="serverAi.ad" />')

    const providersAt = source.indexOf('id="providers"')
    const bannerAt = source.indexOf('<ProviderAdBanner')
    const replyAt = source.indexOf('id="reply"')
    expect(bannerAt).toBeGreaterThan(providersAt)
    expect(bannerAt).toBeLessThan(replyAt)
    // 横幅数据来自 /ai/balance 的 ad 字段，后台没开启（null）时不渲染
    expect(source).toContain('ad: ProviderAdData | null')
  })

  it('服务商列表提供编辑入口，编辑态复用保存表单', () => {
    expect(source).toContain('const editingProviderId = ref<string | null>(null)')
    expect(source).toContain('icon="edit"')
    expect(source).toContain('@click="startEditProvider(provider)"')
    expect(source).toContain('@click="cancelProviderForm"')
    expect(source).toContain("'保存修改' : '保存服务商'")
  })

  it('保存服务商后自动拉取模型列表', () => {
    expect(source).toContain('await fetchModelsFor(providerId)')
    expect(source).toContain('ai.loadModels(providerId)')
    expect(source).toContain('已获取 ${models.length} 个模型')
  })

  it('模型选择器覆盖服务商主模型与五个默认模型槽位', () => {
    expect(source.match(/<ModelPicker/g)).toHaveLength(6)
    expect(source).not.toContain('keyLocation')
    expect(source).not.toContain('loadProviderKey')
  })

  it('默认模型卡片提供基础/高级模式切换', () => {
    expect(source).toContain('id="defaultModels"')
    // 高级模式才显示记忆与动态模型
    expect(source).toContain('<template v-if="modelAdvanced">')
    expect(source).toContain('label="记忆模型"')
    expect(source).toContain('label="动态模型"')
    // 设置导航里登记锚点
    expect(source).toContain("id=\"defaultModels\"")
    // 模式切换抽成独立组件，两张卡片各自一个开关
    expect(source).toContain("import AdvancedModeToggle from '@/components/settings/AdvancedModeToggle.vue'")
    expect(source.match(/<AdvancedModeToggle/g)).toHaveLength(2)
  })

  it('两张卡片的高级开关互不联动，也不会互相带开', () => {
    expect(source).toContain('const modelAdvanced = ref(false)')
    expect(source).toContain('const contextAdvanced = ref(false)')
    expect(source).toContain('<AdvancedModeToggle :model-value="modelAdvanced"')
    expect(source).toContain('<AdvancedModeToggle :model-value="contextAdvanced"')
    // 上下文数值只认自己的开关
    expect(source).toContain('<template v-if="contextAdvanced">')
    expect(source).not.toContain('const advancedMode = ref(false)')
    expect(source).not.toContain('saveAdvancedMode')
  })

  it('上下文档位用预设进度条选，数值留在高级模式里改', () => {
    expect(source).toContain("import PresetSlider from '@/components/ui/form/PresetSlider.vue'")
    expect(source).toContain('const contextSteps = computed(')
    // 档位按钮已被进度条取代
    expect(source).not.toContain('const CONTEXT_TIERS')
    expect(source).toContain('<PresetSlider')
    expect(source).toContain('@update:model-value="onContextTier"')
    // 说明里带上每档的实际总量，拖动前就知道贵多少
    expect(source).toContain('function budgetCeiling')
    expect(source).toContain('caption: `每轮约 ${total.toLocaleString()} token`')
  })

  it('档位一共五档，最低档叫经济', () => {
    expect(source).toContain('AI_CONTEXT_TIERS,')
    expect(source).toContain('AI_CONTEXT_TIER_LABELS,')
    expect(source).toContain('AI_CONTEXT_TIERS.map((tier) => {')
    // 档位名统一由 shared 提供，设置页与助手确认卡片不会各叫一套
    expect(source).toContain('label: AI_CONTEXT_TIER_LABELS[tier],')
    expect(source).not.toContain('省流量')
  })

  it('开了高级就藏起进度条，免得两套控件同时改同一个值', () => {
    expect(source).toContain('v-if="!contextAdvanced"')
    const rowAt = source.indexOf('label="窗口档位"')
    const advancedAt = source.indexOf('<template v-if="contextAdvanced">')
    expect(rowAt).toBeGreaterThan(0)
    expect(advancedAt).toBeGreaterThan(rowAt)
  })

  it('默认模型槽位是服务商加模型的组合，清空任一即取消', () => {
    expect(source).toContain(
      "type ModelSlotKind = 'default' | 'vision' | 'memory' | 'embedding' | 'moments'",
    )
    expect(source).toContain('async function saveModelSlot')
    expect(source).toContain('function onSlotProvider')
    expect(source).toContain('function onSlotModel')
    // reka 的 SelectItem 不接受空字符串 value，用哨兵值表示「不设置」
    expect(source).toContain('const SLOT_NONE')
    expect(source).toContain("{ value: SLOT_NONE, label: '不设置' }")
    // 识图模型迁到全局默认模型后，服务商配置里不再出现识图选择
    expect(source).not.toContain('provider-vision')
    expect(source).not.toContain('saveVisionModel')
  })

  it('默认模型槽位一行两个框：提供商在左、模型在右', () => {
    // Select 根节点自带 w-full，直接传 w-44 会被覆盖成整行宽，必须套定宽容器
    expect(source.match(/<div class="w-44 shrink-0">/g)).toHaveLength(5)
    expect(source).not.toContain('flex w-full flex-wrap items-center gap-1.5')
    // 模型选择器限宽，避免拉成半屏宽的下拉
    expect(source.match(/class="min-w-0 max-w-\[340px\] flex-1"/g)).toHaveLength(5)
  })

  it('服务商可以挂多把 Key，每把各自绑定模型', () => {
    expect(source).toContain('interface ProviderKeyDraft')
    expect(source).toContain('const keyDrafts = ref<ProviderKeyDraft[]>([])')
    expect(source).toContain('function addProviderKey')
    expect(source).toContain('function removeProviderKey')
    // 保存时整体提交 Key 列表，留空密钥沿用旧密文
    expect(source).toContain('keys,')
    expect(source).toContain("...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {})")
    // 绑定为空 = 兜底；改回兜底就是清空绑定
    expect(source).toContain('function clearKeyModels')
    expect(source).toContain('绑定：兜底全部模型')
    // 用某把 Key 拉模型并绑定：已存 Key 走服务端，新 Key 走预览
    expect(source).toContain('function fetchKeyModels')
    expect(source).toContain('aiApi.syncKeyModels(providerId, draft.id)')
    expect(source).toContain('aiApi.previewModels({ baseUrl: providerForm.value.baseUrl, apiKey: plain })')
    // 列表行给个 Key 数量徽标
    expect(source).toContain('Key {{ (provider.apiKeys ?? []).length }}')
  })

  it('服务商行仍提示密钥缺失', () => {
    expect(source).toContain('没有可用的密钥：点编辑补一把 Key')
  })

  it('编辑态密钥留空时改用托管密钥测试连接', () => {
    expect(source).toContain('aiApi.testProviderStored')
    expect(source).toContain('空 Bearer 打上游必然失败')
  })

  it('供应商表单提供 AI 列表：开关、价格与增删', () => {
    expect(source).toContain('AI 列表')
    expect(source).toContain('function importFormModels')
    expect(source).toContain('function addManualModel')
    expect(source).toContain('function removeFormModel')
    expect(source).toContain('function selectableModels')
    // 关闭的 AI 不可被选用：表单里的模型选择器只给启用的模型
    expect(source).toContain('function formSelectableModels')
    // 保存时把 AI 列表一起提交
    expect(source).toContain('models: form.models ?? []')
    // 列表行有启用开关与输入/输出价格
    expect(source).toContain('entry.enabled = $event')
    expect(source).toContain('entry.priceInput = $event')
    expect(source).toContain('entry.priceOutput = $event')
  })

  it('供应商列表行展示已启用 AI 数徽标', () => {
    expect(source).toContain('function enabledCountOf')
    expect(source).toContain('AI {{ enabledCountOf(provider)!.enabled }}/{{ enabledCountOf(provider)!.total }}')
  })

  it('上下文窗口归属具体模型，不在服务商层面配置', () => {
    // 模型行里才有窗口输入，绑定到 AI 列表条目的 contextWindow
    expect(source).toContain('entry.contextWindow = $event')
    expect(source).toContain(':model-value="entry.contextWindow ?? null"')
    // 手动添加与导入列表都要把窗口字段补齐成 null
    expect(source.match(/contextWindow: null/g)?.length).toBeGreaterThanOrEqual(2)
    // 服务商级表单与列表行都不再出现窗口输入
    expect(source).not.toContain('provider-context')
    expect(source).not.toContain('saveContextWindow')
    expect(source).not.toContain('form.contextWindow')
    // 列表行只读展示主模型窗口，入口仍在编辑里
    expect(source).toContain('function contextWindowOf')
    expect(source).toContain('窗口 {{ formatWindow(contextWindowOf(provider)!) }}')
  })

  it('快速导入：选预设填密钥回车即完成，无需走完整表单', () => {
    expect(source).toContain('const quickPresetId = ref<string>')
    expect(source).toContain('const quickApiKey = ref')
    expect(source).toContain('const canQuickImport = computed(')
    expect(source).toContain('async function quickImport')
    // 目标是「填完 Key 就落库」，所以两个入口都直接触发导入
    expect(source).toContain('@keydown.enter.prevent="quickImport"')
    expect(source).toContain('@click="quickImport"')
    // 导入后自动取模型列表与余额
    expect(source).toContain('await fetchModelsFor(result.provider.id, true)')
    expect(source).toContain('已导入 ${preset.name}，获取到 ${count} 个模型')
    // 名称留空用端点主机名兜底，必填项不挡路
    expect(source).toContain('function nameFromBaseUrl')
    expect(source).toContain('form.name.trim() || nameFromBaseUrl(form.baseUrl)')
    // 完整表单仍然保留，供自定义端点与精细配置使用
    expect(source).toContain('function openCustomForm')
    expect(source).toContain('@click="openCustomForm"')
  })

  it('刷新合并为一个动作，余额与模型列表一起刷', () => {
    expect(source).toContain('const refreshingProviders = ref')
    expect(source).toContain('async function refreshProvider')
    expect(source).toContain('ai.loadModels(provider.id)')
    // 两个独立按钮已合并，旧的无障碍标签不再出现
    expect(source).not.toContain('aria-label="刷新余额"')
    expect(source).not.toContain('label="刷新模型列表"')
    expect(source).toContain('aria-label="刷新模型列表与余额"')
    expect(source).toContain('@click="refreshProvider(provider)"')
  })
})
