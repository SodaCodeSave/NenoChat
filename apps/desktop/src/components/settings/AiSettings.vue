<script setup lang="ts">
import { runRowRequest } from './async-actions'
import ErrorText from '@/components/ui/ErrorText.vue'
import { catalogPrice, fillEmptyPrices, listRadarPresets, loadPriceCatalog, type PriceCatalog, type PriceSuggestion } from '@/services/price-radar'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { errorText } from '@/api/error-display'
import type {
  AiContextLimits,
  AiContextTier,
  AiGlobalSettings,
  AiProvider,
  AiProviderKey,
  AiProviderModel,
} from '@nenochat/shared'
import {
  AI_CONTEXT_LIMITS,
  AI_CONTEXT_TIERS,
  AI_CONTEXT_TIER_LABELS,
  DEFAULT_AI_CONTEXT_LIMITS,
  deriveContextBudget,
} from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import IconButton from '@/components/ui/IconButton.vue'
import SvgIcon from '@/components/ui/SvgIcon.vue'
import SettingsBlock from '@/components/ui/form/SettingsBlock.vue'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import SettingRow from '@/components/ui/form/SettingRow.vue'
import Field from '@/components/ui/form/Field.vue'
import TextInput from '@/components/ui/form/TextInput.vue'
import NumberInput from '@/components/ui/form/NumberInput.vue'
import PresetSlider from '@/components/ui/form/PresetSlider.vue'
import Select from '@/components/ui/form/Select.vue'
import Switch from '@/components/ui/form/Switch.vue'
import Button from '@/components/ui/form/Button.vue'
import Alert from '@/components/ui/form/Alert.vue'
import ConfirmDialog from '@/components/ui/form/ConfirmDialog.vue'
import TypeToConfirmDialog from '@/components/ui/form/TypeToConfirmDialog.vue'
import { aiApi, type ProviderInput, type ProviderKeyInput } from '@/api/ai'
import { uploadFile } from '@/api/files'
import { resolveFileUrl } from '@/api/http'
import { useAiStore } from '@/stores/ai'
import { useSettingsStatusStore } from '@/stores/settings-status'
import { AI_PROVIDER_PRESETS, matchModelIcon, matchProviderIcon, radarProviderIcon } from '@/config/ai-providers'
import type { ProviderAdData } from '@/config/provider-ad'
import { isTauri } from '@/platform/device'
import ProviderAdBanner from '@/components/settings/ProviderAdBanner.vue'
import AdvancedModeToggle from '@/components/settings/AdvancedModeToggle.vue'
import ModelPicker from '@/components/settings/ModelPicker.vue'
import GlobalModelPicker from '@/components/settings/GlobalModelPicker.vue'

const ai = useAiStore()
const settingsStatus = useSettingsStatusStore()

const providers = ref<AiProvider[]>([])
/** 服务器统一供 AI 的个人视图；enabled=false 时自定义供应商照常可用 */
const serverAi = ref<{
  enabled: boolean
  balance: number
  rechargeUrl: string | null
  models: AiProviderModel[]
  /** 设置页推广横幅；null = 后台未开启（默认） */
  ad: ProviderAdData | null
} | null>(null)
const loading = ref(true)
const error = ref<unknown>(null)
const notice = ref<string | null>(null)

const showProviderForm = ref(false)
const editingProviderId = ref<string | null>(null)
const savingProvider = ref(false)
const testing = ref(false)
/** 每行一个刷新按钮，余额与模型列表一起刷，锁定键就是服务商 id */
const refreshingProviders = ref<Record<string, boolean>>({})
const fetchingModels = ref(false)

/** 快速导入：选中预设、粘上密钥就能直接落库，不必再走一遍完整表单 */
const quickPresetId = ref<string>(AI_PROVIDER_PRESETS[0]?.id ?? '')
const quickApiKey = ref('')
const quickImporting = ref(false)
const quickPreset = computed(
  () => AI_PROVIDER_PRESETS.find((p) => p.id === quickPresetId.value) ?? null,
)
const canQuickImport = computed(
  () => Boolean(quickPreset.value && (quickPreset.value.keyless || quickApiKey.value.trim())),
)

/** 当前正在编辑的服务商；为空表示表单处于添加模式 */
const editingProvider = computed(
  () => providers.value.find((p) => p.id === editingProviderId.value) ?? null,
)

const pendingRemoveProvider = ref<AiProvider | null>(null)
const removingProvider = ref(false)

/** 手动往 AI 列表里添加模型的输入草稿 */
const manualModelDraft = ref('')

const providerForm = ref<ProviderInput>({
  name: '',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-6-luna',
  models: [],
  iconUrl: null,
})

const radarExpanded = ref(false)
const radarCatalog = ref<PriceCatalog>()
const radarLoading = ref(false)
const radarError = ref(false)
const radarPresets = computed(() => radarCatalog.value ? listRadarPresets(radarCatalog.value, AI_PROVIDER_PRESETS) : [])
let radarRequest: Promise<PriceCatalog> | undefined

function refreshRadar(): Promise<PriceCatalog> {
  if (radarRequest) return radarRequest
  radarLoading.value = true
  radarError.value = false
  radarRequest = loadPriceCatalog().then((data) => {
    radarCatalog.value = data
    return data
  }).catch((error: unknown) => {
    radarError.value = true
    throw error
  }).finally(() => {
    radarLoading.value = false
    radarRequest = undefined
  })
  return radarRequest
}

function toggleRadar(): void {
  radarExpanded.value = !radarExpanded.value
  if (radarExpanded.value) void refreshRadar().catch(() => {})
}

watch(() => showProviderForm.value && (providerForm.value.models?.length ?? 0) > 0, (visible) => {
  if (visible) void refreshRadar().catch(() => {})
})

function canSuggestPrice(entry: AiProviderModel): boolean {
  const data = radarCatalog.value
  if (!data || !data.pricesCompatible) return true
  const { baseUrl, name } = providerForm.value
  return catalogPrice(data, baseUrl, entry.model, AI_PROVIDER_PRESETS, name) !== null
}

function selectRadarPreset(preset: (typeof radarPresets.value)[number]): void {
  // Dynamic endpoints are shown in the normal form before any key is entered or sent.
  openCustomForm()
  quickApiKey.value = ''
  providerForm.value = { ...providerForm.value, name: preset.name, baseUrl: preset.baseUrl, model: preset.model }
  addFormModel(preset.model)
}

const priceStates = ref(new Map<AiProviderModel, { loading: boolean; message: string }>())
let priceGeneration = 0
const pricePending = ref<{ entry: AiProviderModel; suggestion: PriceSuggestion; name: string; baseUrl: string; model: string } | null>(null)
async function suggestPrice(entry: AiProviderModel) {
  const generation = ++priceGeneration
  pricePending.value = null
  const { name, baseUrl } = providerForm.value
  const model = entry.model
  const valid = () => providerForm.value.name === name && providerForm.value.baseUrl === baseUrl && !!providerForm.value.models?.includes(entry) && entry.model === model
  const suggestion = await runRowRequest(priceStates.value, entry,
    async () => {
      const data = await refreshRadar()
      if (data.pricesError) throw data.pricesError
      return catalogPrice(data, baseUrl, model, AI_PROVIDER_PRESETS, name)
    }, valid, 10000)
  if (!valid() || suggestion === undefined) return
  if (!suggestion) priceStates.value.set(entry, { loading: false, message: '未找到唯一且单位兼容的价格；请检查后重试。' })
  else if (generation === priceGeneration) pricePending.value = { entry, suggestion, name, baseUrl, model }

}
function applyPrice() {
  const pending = pricePending.value
  if (pending && providerForm.value.name === pending.name && providerForm.value.baseUrl === pending.baseUrl && providerForm.value.models?.includes(pending.entry) && pending.entry.model === pending.model) {
    const { entry, suggestion } = pending
    fillEmptyPrices(entry, suggestion)
  }
  pricePending.value = null
}

/** 图标上传与抓取的独立状态，跟服务商保存流程解耦 */
const iconInput = ref<HTMLInputElement | null>(null)
const uploadingIcon = ref(false)
const fetchingIcon = ref(false)

/** 一把 Key 的编辑草稿：apiKey 留空表示沿用服务端已存密文 */
interface ProviderKeyDraft {
  id?: string
  label: string
  apiKey: string
  models: string[]
  priority: number
  enabled: boolean
  /** 已存密钥的掩码，用来提示「留空不改」 */
  masked: string | null
  fetching: boolean
}

/** 表单里的 Key 列表；保存时整体提交，顺序即展示顺序 */
const keyDrafts = ref<ProviderKeyDraft[]>([])

function keyDraftFromKey(key: AiProviderKey): ProviderKeyDraft {
  return {
    id: key.id,
    label: key.label,
    apiKey: '',
    models: [...key.models],
    priority: key.priority,
    enabled: key.enabled,
    masked: key.apiKeyMasked,
    fetching: false,
  }
}

function addProviderKey(): void {
  keyDrafts.value.push({
    label: `Key ${keyDrafts.value.length + 1}`,
    apiKey: '',
    models: [],
    priority: 0,
    enabled: true,
    masked: null,
    fetching: false,
  })
}

function removeProviderKey(index: number): void {
  keyDrafts.value.splice(index, 1)
}

/** 清掉绑定 = 改回兜底，任何没被显式绑定的模型都能用它 */
function clearKeyModels(draft: ProviderKeyDraft): void {
  draft.models = []
}

function removeKeyModel(draft: ProviderKeyDraft, model: string): void {
  draft.models = draft.models.filter((item) => item !== model)
}

/**
 * 用某一把 Key 拉模型列表并记成它的绑定：
 * 已存的 Key 走服务端（密钥不出服务端），表单里新填的走预览接口。
 */
async function fetchKeyModels(draft: ProviderKeyDraft): Promise<void> {
  if (draft.fetching) return
  draft.fetching = true
  error.value = null
  notice.value = null
  try {
    const providerId = editingProvider.value?.id
    if (draft.id && providerId) {
      const result = await aiApi.syncKeyModels(providerId, draft.id)
      draft.models = [...result.models]
      draft.masked = result.provider.apiKeys?.find((key) => key.id === draft.id)?.apiKeyMasked ?? draft.masked
      providers.value = providers.value.map((p) => (p.id === result.provider.id ? result.provider : p))
      ai.providers = ai.providers.map((p) => (p.id === result.provider.id ? result.provider : p))
      notice.value =
        result.models.length > 0
          ? `这把 Key 绑定了 ${result.models.length} 个模型`
          : '这个端点没有返回模型列表，绑定保持不变'
      return
    }

    const plain = draft.apiKey.trim()
    if (!plain) {
      error.value = '先填这把 Key 的密钥，再拉模型列表'
      return
    }
    const result = await aiApi.previewModels({ baseUrl: providerForm.value.baseUrl, apiKey: plain })
    draft.models = [...result.models]
    notice.value =
      result.models.length > 0
        ? `这把 Key 绑定了 ${result.models.length} 个模型`
        : '这个端点没有返回模型列表'
  } catch (e) {
    error.value = e instanceof Error ? e : '拉取模型列表失败'
  } finally {
    draft.fetching = false
  }
}

/** 分段规则跟随全局设置；读不到时按默认值展示 */
const SEGMENT_FALLBACK = { enabled: true, pattern: '[。！？!?\\n]' }
const segmentEnabled = ref(SEGMENT_FALLBACK.enabled)
const segmentPattern = ref(SEGMENT_FALLBACK.pattern)
const segmentSaving = ref(false)
const segmentSaved = ref(false)
const segmentError = ref<unknown>(null)
let segmentTimer: ReturnType<typeof setTimeout> | null = null

/** 流式输出跟随全局设置；读不到时按默认关闭展示 */
const STREAM_FALLBACK = false
const streamEnabled = ref(false)
const streamSaving = ref(false)
const streamSaved = ref(false)
const streamError = ref<unknown>(null)
let streamTimer: ReturnType<typeof setTimeout> | null = null

/** 调试模式跟随全局设置；读不到时按默认关闭展示 */
const DEBUG_FALLBACK = false
const debugMode = ref(false)
const debugSaving = ref(false)
const debugSaved = ref(false)
const debugError = ref<unknown>(null)
let debugTimer: ReturnType<typeof setTimeout> | null = null

/** GalGame 模式跟随全局设置；读不到时按默认关闭展示 */
const galgameEnabled = ref(false)
const galgameSaving = ref(false)
const galgameSaved = ref(false)
const galgameError = ref<unknown>(null)
let galgameTimer: ReturnType<typeof setTimeout> | null = null

/* ------------------------------ 上下文与输入 ------------------------------ */

/** 上下文窗口设置：档位 + 四个预算数值，改完即时保存（防抖） */
const contextLimits = ref<AiContextLimits>({ ...DEFAULT_AI_CONTEXT_LIMITS })
const contextSaving = ref(false)
const contextSaved = ref(false)
const contextError = ref<unknown>(null)
let contextTimer: ReturnType<typeof setTimeout> | null = null

/** 各块预算合计，给用户一个「这一轮最多要花多少」的直观数字 */
function budgetCeiling(limits: AiContextLimits): number {
  const budget = deriveContextBudget(limits)
  return (
    budget.recent +
    budget.system +
    budget.example +
    budget.profile +
    budget.summary +
    budget.memories +
    budget.connector +
    budget.connectorFetch +
    budget.schedule
  )
}

const contextCeiling = computed(() => budgetCeiling(contextLimits.value))

/** 各档的总量写进进度条说明里，让用户在拖动前就知道贵多少 */
const contextSteps = computed(() =>
  AI_CONTEXT_TIERS.map((tier) => {
    // 取到百位就够了，精确到个位反而让说明读起来像噪声
    const total = Math.round(budgetCeiling(AI_CONTEXT_LIMITS[tier]) / 100) * 100
    return {
      value: tier,
      label: AI_CONTEXT_TIER_LABELS[tier],
      caption: `每轮约 ${total.toLocaleString()} token`,
    }
  }),
)

async function saveContextLimits(): Promise<void> {
  contextError.value = null
  contextSaving.value = true
  try {
    await ai.saveSettings({ contextLimits: { ...contextLimits.value } })
    contextSaved.value = true
    if (contextTimer) clearTimeout(contextTimer)
    contextTimer = setTimeout(() => {
      contextSaved.value = false
    }, 1600)
  } catch (e) {
    contextError.value = e instanceof Error ? e : '保存失败'
  } finally {
    contextSaving.value = false
  }
}

/** 数字输入防抖保存：边调边存会把请求打爆 */
function updateContextLimit(key: Exclude<keyof AiContextLimits, 'tier'>, value: number | null): void {
  if (value === null) return
  contextLimits.value = { ...contextLimits.value, [key]: value }
  if (contextTimer) clearTimeout(contextTimer)
  contextTimer = setTimeout(() => void saveContextLimits(), 600)
}

/** 切档位：直接套用预设值，再立刻存 */
async function applyContextTier(tier: AiContextTier): Promise<void> {
  if (contextLimits.value.tier === tier) return
  contextLimits.value = { ...AI_CONTEXT_LIMITS[tier] }
  await saveContextLimits()
}

/** 进度条给的是档位名，转成具体档位再落库 */
function onContextTier(value: string | number | null): void {
  if (typeof value !== 'string') return
  void applyContextTier(value as AiContextTier)
}

/* ------------------------------ 默认模型设置 ------------------------------ */

/** 默认模型槽位：服务商 + 模型，空串表示未设置 */
interface ModelSlot {
  providerId: string
  model: string
}

type ModelSlotKind = 'default' | 'vision' | 'memory' | 'embedding' | 'moments'

/**
 * 两张卡片各有一个「高级」开关，只管自己露出多少细节：
 * 默认模型卡片控制记忆 / 向量 / 动态模型，上下文卡片控制各项预算数值。
 * 两者互不联动，也不落库——它只是当前这次查看的展示方式。
 */
const modelAdvanced = ref(false)
const contextAdvanced = ref(false)
const modelSlots = ref<Record<ModelSlotKind, ModelSlot>>({
  default: { providerId: '', model: '' },
  vision: { providerId: '', model: '' },
  memory: { providerId: '', model: '' },
  embedding: { providerId: '', model: '' },
  moments: { providerId: '', model: '' },
})
const modelSlotSaving = ref(false)
const modelSlotError = ref<unknown>(null)
const modelSlotSaved = ref(false)
let modelSlotTimer: ReturnType<typeof setTimeout> | null = null

watch(
  () => ai.globalSettings,
  (value) => {
    segmentEnabled.value = value?.segmentEnabled ?? SEGMENT_FALLBACK.enabled
    segmentPattern.value = value?.segmentPattern ?? SEGMENT_FALLBACK.pattern
    streamEnabled.value = value?.streamEnabled ?? STREAM_FALLBACK
    debugMode.value = value?.debugMode ?? DEBUG_FALLBACK
    galgameEnabled.value = value?.galgameEnabled ?? false
    contextLimits.value = { ...(value?.contextLimits ?? DEFAULT_AI_CONTEXT_LIMITS) }
    modelSlots.value = {
      default: { providerId: value?.defaultModelProviderId ?? '', model: value?.defaultModel ?? '' },
      vision: { providerId: value?.visionModelProviderId ?? '', model: value?.visionModel ?? '' },
      memory: { providerId: value?.memoryModelProviderId ?? '', model: value?.memoryModel ?? '' },
      embedding: {
        providerId: value?.embeddingModelProviderId ?? '',
        model: value?.embeddingModel ?? '',
      },
      moments: { providerId: value?.momentsModelProviderId ?? '', model: value?.momentsModel ?? '' },
    }
  },
  { immediate: true },
)

/** 调试模式开关即时保存：开了之后会话底栏与群聊决策条才会显示 */
async function saveDebugMode(): Promise<void> {
  debugError.value = null
  debugSaving.value = true
  try {
    await ai.saveSettings({ debugMode: debugMode.value })
    debugSaved.value = true
    if (debugTimer) clearTimeout(debugTimer)
    debugTimer = setTimeout(() => {
      debugSaved.value = false
    }, 1600)
  } catch (e) {
    debugError.value = e instanceof Error ? e : '保存失败'
  } finally {
    debugSaving.value = false
  }
}

/** GalGame 模式开关即时保存：关掉后不再生成任何候选 */
async function saveGalgame(): Promise<void> {
  galgameError.value = null
  galgameSaving.value = true
  try {
    await ai.saveSettings({ galgameEnabled: galgameEnabled.value })
    galgameSaved.value = true
    if (galgameTimer) clearTimeout(galgameTimer)
    galgameTimer = setTimeout(() => {
      galgameSaved.value = false
    }, 1600)
  } catch (e) {
    galgameError.value = e instanceof Error ? e : '保存失败'
  } finally {
    galgameSaving.value = false
  }
}

/** 开关即时保存 */
async function saveStream(): Promise<void> {
  streamError.value = null
  streamSaving.value = true
  try {
    await ai.saveSettings({ streamEnabled: streamEnabled.value })
    streamSaved.value = true
    if (streamTimer) clearTimeout(streamTimer)
    streamTimer = setTimeout(() => {
      streamSaved.value = false
    }, 1600)
  } catch (e) {
    streamError.value = e instanceof Error ? e : '保存失败'
  } finally {
    streamSaving.value = false
  }
}

/** 开关与正则都即时保存，保存前先校验正则能不能编译 */
async function saveSegment(): Promise<void> {
  segmentError.value = null
  if (!segmentPattern.value.trim()) {
    segmentError.value = '分隔符正则不能为空'
    return
  }
  try {
    new RegExp(segmentPattern.value)
  } catch {
    segmentError.value = '正则写错了，先改好再保存'
    return
  }

  segmentSaving.value = true
  try {
    await ai.saveSettings({
      segmentEnabled: segmentEnabled.value,
      segmentPattern: segmentPattern.value,
    })
    segmentSaved.value = true
    if (segmentTimer) clearTimeout(segmentTimer)
    segmentTimer = setTimeout(() => {
      segmentSaved.value = false
    }, 1600)
  } catch (e) {
    segmentError.value = e instanceof Error ? e : '保存失败'
  } finally {
    segmentSaving.value = false
  }
}

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const providerResult = await aiApi.providers()
    providers.value = providerResult.providers
    await ai.load()
    // 服务器统一供 AI 的余额/可用模型；接口失败不打断主流程
    try {
      serverAi.value = await aiApi.balance()
    } catch {
      serverAi.value = null
    }
  } catch (e) {
    error.value = e instanceof Error ? e : '读取 AI 配置失败'
  } finally {
    loading.value = false
  }
}

async function testSavedKey(keyId: string): Promise<void> {
  const providerId = editingProviderId.value
  if (!providerId || testing.value) return
  testing.value = true
  notice.value = null
  error.value = null
  try {
    const result = await aiApi.testProviderStored(providerId, { keyId })
    if (editingProviderId.value !== providerId) return
    notice.value = result.ok ? '指定的已保存 Key 连接成功（未切换密钥）' : '指定 Key 连接失败'
  } catch (e) {
    if (editingProviderId.value === providerId) error.value = e instanceof Error ? e : '指定 Key 连接失败'
  } finally {
    testing.value = false
  }
}

async function testConnection(): Promise<void> {
  testing.value = true
  notice.value = null
  error.value = null
  settingsStatus.begin()
  try {
    const editingId = editingProviderId.value
    const drafts = keyDrafts.value.filter((draft) => draft.apiKey.trim())
    if (editingId && drafts.length) throw new Error('请先保存密钥，再按已保存的模型路由测试')
    if (!editingId && drafts.length > 1) throw new Error('请先保存服务商，再按模型路由测试多把 Key')
    const draft = drafts[0]
    if (draft && (!draft.enabled || (draft.models.length > 0 && !draft.models.includes(providerForm.value.model)))) {
      throw new Error('这把 Key 未启用或未绑定当前模型，请先保存配置')
    }
    const result = editingId
      ? await aiApi.testProviderStored(editingId, {
          model: providerForm.value.model.trim() || undefined,
        })
      : await aiApi.testProvider({
          baseUrl: providerForm.value.baseUrl,
          apiKey: draft?.apiKey.trim() ?? '',
          model: providerForm.value.model,
        })
    notice.value = result.ok
      ? `连接成功（${editingId ? '已保存的模型路由' : draft?.label || '无密钥端点'}）`
      : '连接失败'
    settingsStatus.succeed()
  } catch (e) {
    error.value = e instanceof Error ? e : '连接失败'
    settingsStatus.fail(errorText(error.value, '连接失败'))
  } finally {
    testing.value = false
  }
}

async function saveProvider(): Promise<void> {
  const editingId = editingProviderId.value
  const form = providerForm.value
  error.value = null
  notice.value = null

  const keys = keyDrafts.value.map<ProviderKeyInput>((draft) => ({
    ...(draft.id ? { id: draft.id } : {}),
    label: draft.label.trim() || '默认密钥',
    ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
    models: [...draft.models],
    priority: draft.priority,
    enabled: draft.enabled,
  }))
  const newKeyWithoutSecret = keys.some((key) => !key.id && !key.apiKey)
  if (newKeyWithoutSecret) {
    error.value = '新加的 Key 还没有填密钥'
    return
  }

  const payload: ProviderInput = {
    name: form.name.trim() || nameFromBaseUrl(form.baseUrl),
    baseUrl: form.baseUrl,
    model: form.model,
    models: form.models ?? [],
    iconUrl: form.iconUrl ?? null,
    keys,
  }

  savingProvider.value = true
  settingsStatus.begin()
  try {
    let providerId: string
    if (editingId) {
      const result = await aiApi.updateProvider(editingId, payload)
      providerId = result.provider.id
      notice.value = '已保存修改'
    } else {
      const result = await aiApi.createProvider(payload)
      providerId = result.provider.id
      notice.value = '已添加 AI 服务商'
    }
    stopEditProvider()
    showProviderForm.value = false
    await load()
    void probeMissingBalances()
    await fetchModelsFor(providerId)
    settingsStatus.succeed()
  } catch (e) {
    const message = errorText(e, '保存服务商失败')
    error.value = message
    settingsStatus.fail(message, () => void saveProvider())
  } finally {
    savingProvider.value = false
  }
}

/** 统一模型选择框共用的模型缓存，Pinia 的 ref 在模板里显式解包一次 */
const modelCache = computed(() => ai.modelsByProvider)

/** 读取某服务商已缓存的模型列表 */
function modelsOf(providerId?: string | null): string[] {
  return providerId ? ai.modelsByProvider[providerId] ?? [] : []
}

/** 表单里主模型 / 识图模型的可选项，跟随表单里的 AI 列表实时变化 */
function formSelectableModels(): string[] {
  const list = providerForm.value.models ?? []
  if (list.length > 0) return list.filter((m) => m.enabled).map((m) => m.model)
  return modelsOf(editingProvider.value?.id)
}

/** 表单 AI 列表里追加一个模型；重复添加直接忽略 */
function addFormModel(model: string): void {
  const name = model.trim()
  if (!name) return
  if ((providerForm.value.models ?? []).some((m) => m.model === name)) return
  providerForm.value.models = [
    ...(providerForm.value.models ?? []),
    { model: name, enabled: true, priceInput: null, priceOutput: null, priceCached: null, contextWindow: null },
  ]
}

/** 手动添加输入框的回车 / 按钮入口 */
function addManualModel(): void {
  addFormModel(manualModelDraft.value)
  manualModelDraft.value = ''
}

/** 导入服务商端点返回的模型列表：编辑态走托管密钥，新建态用表单明文 */
const importingModels = ref(false)

async function importFormModels(): Promise<void> {
  if (importingModels.value) return
  const providerId = editingProvider.value?.id
  const baseUrl = providerForm.value.baseUrl.trim()
  if (!providerId && !baseUrl) {
    error.value = '先填 Base URL 再导入模型列表'
    return
  }

  importingModels.value = true
  error.value = null
  notice.value = null
  try {
    let fetched: string[]
    if (providerId) {
      const result = await aiApi.providerModels(providerId)
      fetched = result.models
      ai.modelsByProvider = { ...ai.modelsByProvider, [providerId]: fetched }
    } else {
      // 新建服务商还没落库，用表单里第一把明文 Key 预览；本地端点空 Key 也能拉
      const apiKey = keyDrafts.value.map((d) => d.apiKey.trim()).find((key) => key.length > 0) ?? ''
      fetched = (await aiApi.previewModels({ baseUrl, apiKey })).models
    }
    if (fetched.length === 0) {
      notice.value = '这个端点没有返回模型列表，可手动输入模型名'
      return
    }
    const existing = new Map((providerForm.value.models ?? []).map((m) => [m.model, m]))
    providerForm.value.models = fetched.map(
      (model) =>
        existing.get(model) ?? {
          model,
          enabled: true,
          priceInput: null,
          priceOutput: null,
          priceCached: null,
          contextWindow: null,
        },
    )
    notice.value = `已获取 ${fetched.length} 个模型并导入 AI 列表`
  } catch (e) {
    error.value = e instanceof Error ? e : '获取模型列表失败'
  } finally {
    importingModels.value = false
  }
}

function removeFormModel(index: number): void {
  providerForm.value.models = (providerForm.value.models ?? []).filter((_, i) => i !== index)
}

/** 某服务商已启用几个 AI，列表行的徽标用 */
function enabledCountOf(provider: AiProvider): { enabled: number; total: number } | null {
  const list = provider.models ?? []
  if (list.length === 0) return null
  return { enabled: list.filter((m) => m.enabled).length, total: list.length }
}

/**
 * 拉取某服务商的模型列表并写进缓存。
 * quiet 时不改 notice，返回模型数量供调用方自己组织提示。
 */
async function fetchModelsFor(providerId: string, quiet = false): Promise<number | null> {
  fetchingModels.value = true
  try {
    const models = await ai.loadModels(providerId)
    if (!quiet) {
      notice.value = models.length > 0
        ? `已获取 ${models.length} 个模型`
        : '已保存，但这个端点没有返回模型列表，可手动输入模型名'
    }
    return models.length
  } catch {
    if (!quiet) notice.value = '已保存，但模型列表获取失败，可手动输入模型名'
    return null
  } finally {
    fetchingModels.value = false
  }
}

/** 进入编辑态：云端密钥不可读取，留空表示不改动 */
function startEditProvider(provider: AiProvider): void {
  error.value = null
  notice.value = null
  editingProviderId.value = provider.id
  showProviderForm.value = true
  providerForm.value = {
    name: provider.name,
    baseUrl: provider.baseUrl,
    model: provider.model,
    models: (provider.models ?? []).map((m) => ({ ...m })),
    iconUrl: provider.iconUrl ?? null,
  }
  keyDrafts.value = (provider.apiKeys ?? []).map(keyDraftFromKey)
  manualModelDraft.value = ''
}

function stopEditProvider(): void {
  editingProviderId.value = null
  resetProviderForm()
}

function cancelProviderForm(): void {
  stopEditProvider()
  showProviderForm.value = false
}

/** 价格展示：未配置显示 —，数值去掉多余的尾零 */
function fmtPrice(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—'
  return String(value)
}

/** 充值链接：桌面端走系统浏览器，浏览器端新开标签页 */
async function openRecharge(): Promise<void> {
  const url = serverAi.value?.rechargeUrl
  if (!url) return
  if (isTauri()) {
    const { openUrl } = await import('@tauri-apps/plugin-opener')
    await openUrl(url)
  } else {
    window.open(url, '_blank', 'noopener')
  }
}

function toggleProviderForm(): void {
  if (showProviderForm.value) stopEditProvider()
  else resetProviderForm()
  showProviderForm.value = !showProviderForm.value
}

function resetProviderForm(): void {
  providerForm.value = {
    name: '',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-6-luna',
    models: [],
    iconUrl: null,
  }
  keyDrafts.value = []
  manualModelDraft.value = ''
}

/** 名称没填时用端点主机名兜底，回车直接导入就不会因为必填项卡住 */
function nameFromBaseUrl(baseUrl: string): string {
  try {
    return new URL(baseUrl).host
  } catch {
    return '自定义服务商'
  }
}

/** 快速导入：按预设建服务商，随后自动取模型列表与余额 */
async function quickImport(): Promise<void> {
  const preset = quickPreset.value
  if (!preset || quickImporting.value) return
  const apiKey = quickApiKey.value.trim()
  if (!preset.keyless && !apiKey) {
    error.value = '先填入 API Key'
    notice.value = null
    return
  }

  quickImporting.value = true
  error.value = null
  notice.value = null
  settingsStatus.begin()
  try {
    const result = await aiApi.createProvider({
      name: preset.name,
      baseUrl: preset.baseUrl,
      model: preset.model,
      models: [],
      // 导入时填的这把 Key 先当兜底；之后可以在编辑里按模型拆开
      ...(apiKey
        ? { keys: [{ label: '默认密钥', apiKey, models: [], priority: 0, enabled: true }] }
        : {}),
    })
    quickApiKey.value = ''
    stopEditProvider()
    showProviderForm.value = false
    await load()
    const count = await fetchModelsFor(result.provider.id, true)
    notice.value =
      count && count > 0
        ? `已导入 ${preset.name}，获取到 ${count} 个模型`
        : `已导入 ${preset.name}，但这个端点没有返回模型列表`
    void refreshBalance(result.provider, true)
    settingsStatus.succeed()
  } catch (e) {
    const message = errorText(e, '导入服务商失败')
    error.value = message
    settingsStatus.fail(message, () => void quickImport())
  } finally {
    quickImporting.value = false
  }
}

/** 打开完整表单，用于私有端点或需要精细配置价格的场景 */
function openCustomForm(): void {
  stopEditProvider()
  showProviderForm.value = true
}

/** 表单里 API Key 回车直达保存：预设已填好名称与端点时这就是最后一步 */
function submitOnApiKeyEnter(): void {
  if (editingProviderId.value || savingProvider.value) return
  if (!keyDrafts.value.some((draft) => draft.apiKey.trim())) return
  void saveProvider()
}

/** 把预设的端点与推荐模型填进表单，名字留空时也一并带上 */
function applyPreset(presetId: string): void {
  const preset = AI_PROVIDER_PRESETS.find((p) => p.id === presetId)
  if (!preset) return
  providerForm.value = {
    ...providerForm.value,
    name: preset.name,
    baseUrl: preset.baseUrl,
    model: preset.model,
  }
}

type IconProvider = Pick<AiProvider, 'name' | 'baseUrl'> & { iconUrl?: string | null }

function providerIcon(provider: IconProvider): string | null {
  const preset = radarPresets.value.find(p => p.name === provider.name && p.baseUrl === provider.baseUrl)
  return radarProviderIcon(preset?.lobeIconId) ?? matchProviderIcon(provider.name, provider.baseUrl)
}

/** 自定义图标优先（上传或从站点抓取），没有则退回预设匹配 */
function providerIconUrl(provider: IconProvider): string | null {
  return resolveFileUrl(provider.iconUrl)
}

function modelIcon(model: string): string | null {
  return matchModelIcon(model)
}

function pickIconFile(): void {
  if (uploadingIcon.value || fetchingIcon.value) return
  iconInput.value?.click()
}

async function onIconFileChange(event: Event): Promise<void> {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  target.value = ''
  if (!file) return
  if (!file.type.startsWith('image/')) {
    error.value = '图标请选择图片文件'
    return
  }
  if (file.size > 5 * 1024 * 1024) {
    error.value = '图标不能超过 5MB'
    return
  }

  error.value = null
  notice.value = null
  uploadingIcon.value = true
  try {
    const attachment = await uploadFile(file, { kind: 'file' })
    providerForm.value.iconUrl = attachment.url
    notice.value = '图标已就绪，保存服务商后生效'
  } catch (e) {
    error.value = e instanceof Error ? e : '图标上传失败'
  } finally {
    uploadingIcon.value = false
  }
}

/** 按当前表单里的 Base URL 抓站点图标；服务端下载落附件，前端只拿相对地址 */
async function fetchFormIcon(): Promise<void> {
  const baseUrl = providerForm.value.baseUrl.trim()
  if (!baseUrl) {
    error.value = '先填 Base URL 再抓取图标'
    return
  }
  fetchingIcon.value = true
  error.value = null
  notice.value = null
  try {
    const result = await aiApi.fetchProviderFavicon(baseUrl)
    providerForm.value.iconUrl = result.url
    notice.value = '已抓取站点图标，保存服务商后生效'
  } catch (e) {
    error.value = e instanceof Error ? e : '抓取站点图标失败'
  } finally {
    fetchingIcon.value = false
  }
}

/** 余额文案：带货币符号，天文数字按不限额度处理 */
function balanceText(provider: AiProvider): string | null {
  if (!provider.balance) return null
  const amount = Number(provider.balance)
  const symbol = provider.balanceCurrency === 'USD' ? '$' : '¥'
  if (Number.isFinite(amount) && amount >= 1e8) return `${symbol}不限`
  return `${symbol}${provider.balance}`
}

/** 服务商的上下文窗口：优先用主模型自己配的，旧配置落在服务商级作兜底 */
function contextWindowOf(provider: AiProvider): number | null {
  const entry = (provider.models ?? []).find((m) => m.model === provider.model)
  return entry?.contextWindow ?? provider.contextWindow ?? null
}

/** 窗口按千位缩写，128000 读起来比 128k 笨重 */
function formatWindow(value: number): string {
  return value >= 1000 ? `${Math.round(value / 1000)}k` : String(value)
}

/** 单个服务商的服务端余额查询；进入设置时静默补查也走它 */
async function refreshBalance(provider: AiProvider, quiet = false): Promise<void> {
  if (refreshingProviders.value[provider.id]) return
  refreshingProviders.value = { ...refreshingProviders.value, [provider.id]: true }
  try {
    const result = await aiApi.providerBalance(provider.id)
    const updated = result.provider
    providers.value = providers.value.map((p) => (p.id === updated.id ? updated : p))
    ai.providers = ai.providers.map((p) => (p.id === updated.id ? updated : p))
    if (!quiet) {
      notice.value = updated.balance ? `余额：${balanceText(updated)}` : '没有探到可用的余额接口'
    }
  } catch (e) {
    if (!quiet) error.value = e instanceof Error ? e : '余额查询失败'
  } finally {
    const next = { ...refreshingProviders.value }
    delete next[provider.id]
    refreshingProviders.value = next
  }
}

/**
 * 一个按钮同时刷新模型列表与余额：两者都是外部查询，分两个按钮只是多一次点击。
 * 单边失败不拦另一边，两边都失败才算整体失败。
 */
async function refreshProvider(provider: AiProvider): Promise<void> {
  if (refreshingProviders.value[provider.id]) return
  refreshingProviders.value = { ...refreshingProviders.value, [provider.id]: true }
  const [models, balance] = await Promise.allSettled([
    ai.loadModels(provider.id),
    aiApi.providerBalance(provider.id),
  ])
  const next = { ...refreshingProviders.value }
  delete next[provider.id]
  refreshingProviders.value = next

  if (balance.status === 'fulfilled') {
    const updated = balance.value.provider
    providers.value = providers.value.map((p) => (p.id === updated.id ? updated : p))
    ai.providers = ai.providers.map((p) => (p.id === updated.id ? updated : p))
  }

  if (balance.status === 'rejected' && models.status === 'rejected') {
    error.value = balance.reason instanceof Error ? balance.reason : '刷新失败'
    return
  }

  const parts: string[] = []
  if (models.status === 'fulfilled') parts.push(`模型 ${models.value.length} 个`)
  if (balance.status === 'fulfilled' && balance.value.provider.balance) {
    parts.push(`余额 ${balanceText(balance.value.provider)}`)
  }
  if (parts.length === 0) {
    error.value = '模型列表刷新失败，也没探到可用的余额接口'
    return
  }
  notice.value = parts.join(' · ')
}

/** 还没查过余额的服务商在进入设置时静默补查一轮 */
async function probeMissingBalances(): Promise<void> {
  for (const provider of providers.value) {
    if (provider.balanceCheckedAt) continue
    await refreshBalance(provider, true).catch(() => undefined)
  }
}

async function removeProvider(): Promise<void> {
  const provider = pendingRemoveProvider.value
  if (!provider) return
  removingProvider.value = true
  try {
    await aiApi.deleteProvider(provider.id)
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e : '删除服务商失败'
  } finally {
    removingProvider.value = false
    pendingRemoveProvider.value = null
  }
}

/** 默认模型槽位即时保存：服务商或模型任一清空都视为取消该项 */
async function saveModelSlot(kind: ModelSlotKind, slot: ModelSlot): Promise<void> {
  modelSlotError.value = null
  modelSlotSaving.value = true
  const providerId = slot.providerId || null
  const model = slot.model.trim() || null
  const patch: Partial<AiGlobalSettings> =
    kind === 'default'
      ? { defaultModelProviderId: providerId, defaultModel: model }
      : kind === 'vision'
        ? { visionModelProviderId: providerId, visionModel: model }
        : kind === 'memory'
          ? { memoryModelProviderId: providerId, memoryModel: model }
          : kind === 'embedding'
            ? { embeddingModelProviderId: providerId, embeddingModel: model }
            : { momentsModelProviderId: providerId, momentsModel: model }

  try {
    await ai.saveSettings(patch)
    modelSlotSaved.value = true
    if (modelSlotTimer) clearTimeout(modelSlotTimer)
    modelSlotTimer = setTimeout(() => {
      modelSlotSaved.value = false
    }, 1600)
  } catch (e) {
    modelSlotError.value = e instanceof Error ? e : '保存默认模型失败'
  } finally {
    modelSlotSaving.value = false
  }
}

/** 统一选择框一次给出服务商与模型，即时保存 */
function onSlotPick(kind: ModelSlotKind, value: { providerId: string; model: string }): void {
  const slot = modelSlots.value[kind]
  slot.providerId = value.providerId
  slot.model = value.model
  void saveModelSlot(kind, slot)
}

onMounted(() => {
  void load().then(() => {
    void probeMissingBalances()
    for (const provider of providers.value) {
      if (!ai.modelsByProvider[provider.id]) void ai.loadModels(provider.id).catch(() => undefined)
    }
  })
})

// 「已保存」的闪现定时器随组件清掉，避免切走设置页后还回来改状态
onBeforeUnmount(() => {
  if (segmentTimer) clearTimeout(segmentTimer)
  if (streamTimer) clearTimeout(streamTimer)
  if (debugTimer) clearTimeout(debugTimer)
  if (modelSlotTimer) clearTimeout(modelSlotTimer)
  if (contextTimer) clearTimeout(contextTimer)
})
</script>

<template>
  <div class="space-y-3">
    <Alert v-if="error" tone="danger"><ErrorText :error="error" /></Alert>
    <Alert v-else-if="notice" tone="success">{{ notice }}</Alert>

    <SettingsBlock title="模型接入" />
    <SettingsCard
      id="providers"
      title="AI 服务商"
      description="支持任意 OpenAI 兼容端点，密钥加密保存在服务端，保存后自动获取模型列表"
      icon="key"
    >
      <template #actions>
        <Button
          v-if="!serverAi?.enabled && showProviderForm"
          size="sm"
          variant="secondary"
          icon="close"
          @click="toggleProviderForm"
        >
          收起
        </Button>
      </template>

      <!-- 推广横幅：后台配置开关/文案/图标，默认关闭；两种模式下都显示在卡片顶部 -->
      <ProviderAdBanner v-if="serverAi?.ad" :ad="serverAi.ad" />

      <!-- 服务器统一供 AI：大字余额 + 充值 + 可用模型价格，自定义供应商停用 -->
      <div v-if="serverAi?.enabled" class="space-y-4">
        <div class="flex items-center justify-between gap-3 rounded-xl bg-raised px-4 py-3.5">
          <div class="min-w-0">
            <div class="text-[12px] text-muted">余额</div>
            <div class="text-[28px] font-semibold leading-tight tabular-nums text-text-strong">
              ¥ {{ (serverAi.balance ?? 0).toFixed(2) }}
            </div>
          </div>
          <Button
            v-if="serverAi.rechargeUrl"
            variant="primary"
            icon="globe"
            @click="openRecharge"
          >
            充值
          </Button>
        </div>

        <div>
          <div class="mb-1.5 text-[12px] font-medium text-text-strong">可用模型</div>
          <p class="mb-2 text-[11px] leading-relaxed text-muted">
            按实际用量计费（元 / 百万 token）；缓存命中部分按缓存价计，未配缓存价按输入价计
          </p>
          <div class="overflow-hidden rounded-lg bg-raised">
            <div
              v-for="m in serverAi.models"
              :key="m.model"
              class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line/60 px-3 py-2 text-[12px] last:border-b-0"
            >
              <span class="min-w-0 flex-1 truncate font-mono text-text">{{ m.model }}</span>
              <span class="shrink-0 text-muted tabular-nums">输入 {{ fmtPrice(m.priceInput) }}</span>
              <span class="shrink-0 text-muted tabular-nums">缓存 {{ fmtPrice(m.priceCached) }}</span>
              <span class="shrink-0 text-muted tabular-nums">输出 {{ fmtPrice(m.priceOutput) }}</span>
            </div>
            <div v-if="serverAi.models.length === 0" class="px-3 py-3 text-center text-[12px] text-muted">
              暂无可用的模型，请联系管理员
            </div>
          </div>
        </div>

        <Alert tone="info">当前由服务器统一提供 AI 服务，自定义服务商已停用。</Alert>
      </div>
      <template v-else>
      <!-- 快速导入：选预设 + 填密钥一步落库，模型列表与余额随后自动补齐 -->
      <div v-if="!showProviderForm" class="mb-3 space-y-2.5 rounded-lg bg-raised p-3">
        <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <p class="text-[12px] font-medium text-text-strong">快速导入</p>
          <button
            type="button"
            class="text-[12px] text-muted transition-colors hover:text-accent"
            @click="openCustomForm"
          >
            自定义端点与价格
          </button>
        </div>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="preset in AI_PROVIDER_PRESETS"
            :key="preset.id"
            type="button"
            class="flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] transition-colors"
            :class="
              quickPresetId === preset.id
                ? 'border-accent bg-accent/10 text-accent'
                : 'border-line bg-surface-2 text-muted hover:border-accent/50 hover:text-text'
            "
            @click="quickPresetId = preset.id"
          >
            <SvgIcon :source="preset.icon" :label="preset.label" class="h-4 w-4" />
            <SvgIcon
              v-if="preset.textIcon"
              :source="preset.textIcon"
              :label="preset.label"
              auto-width
              class="h-3.5 max-w-[64px]"
            />
            <span v-else>{{ preset.label }}</span>
          </button>
        </div>
        <button
          type="button"
          class="text-[12px] text-accent hover:underline"
          :aria-expanded="radarExpanded"
          aria-controls="radar-provider-presets"
          @click="toggleRadar"
        >{{ radarExpanded ? '收起其他供应商' : '展开其他供应商' }}</button>
        <div v-if="radarExpanded" id="radar-provider-presets" class="space-y-1">
          <p v-if="radarLoading" role="status" class="text-[12px] text-muted">正在读取价格速查供应商…</p>
          <div v-else-if="radarError" class="text-[12px] text-muted">
            价格速查暂不可用。
            <button type="button" class="text-accent hover:underline" @click="refreshRadar().catch(() => {})">重试</button>
          </div>
          <p v-else-if="!radarPresets.length" class="text-[12px] text-muted">暂无其他可导入的供应商。</p>
          <div v-else class="flex flex-wrap gap-1.5">
            <button
              v-for="preset in radarPresets"
              :key="preset.id"
              type="button"
              :title="preset.baseUrl"
              class="flex items-center gap-1.5 rounded-full border border-line bg-surface-2 px-2.5 py-1 text-[12px] text-muted hover:border-accent/50 hover:text-text"
              @click="selectRadarPreset(preset)"
            >
              <SvgIcon v-if="radarProviderIcon(preset.lobeIconId)" :source="radarProviderIcon(preset.lobeIconId)!" class="h-4 w-4" />
              <Icon v-else name="globe" class="h-4 w-4" />
              {{ preset.label }}
            </button>
          </div>
        </div>
        <div class="flex items-center gap-1.5">
          <TextInput
            v-model="quickApiKey"
            class="min-w-0 flex-1"
            type="password"
            autocomplete="off"
            spellcheck="false"
            :placeholder="
              quickPreset?.keyless
                ? `${quickPreset.label} 是本地端点，无需密钥，直接导入`
                : '粘贴 API Key，回车直接导入'
            "
            @keydown.enter.prevent="quickImport"
          />
          <Button
            size="sm"
            variant="primary"
            icon="plus"
            :loading="quickImporting"
            :disabled="!canQuickImport"
            @click="quickImport"
          >
            导入
          </Button>
        </div>
      </div>

      <div v-if="showProviderForm" class="mb-3 space-y-3 rounded-lg bg-raised p-3">
        <p v-if="editingProvider" class="text-[12px] text-muted">
          正在编辑 <span class="font-medium text-text-strong">{{ editingProvider.name }}</span>
        </p>
        <div>
          <p class="mb-1.5 text-[12px] font-medium text-muted">快速预设</p>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="preset in AI_PROVIDER_PRESETS"
              :key="preset.id"
              type="button"
              class="flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] transition-colors"
              :class="
                providerForm.baseUrl === preset.baseUrl
                  ? 'border-accent bg-accent/10 text-accent'
                  : 'border-line bg-surface text-muted hover:border-accent/50 hover:text-text'
              "
              @click="applyPreset(preset.id)"
            >
              <SvgIcon :source="preset.icon" :label="preset.label" class="h-4 w-4" />
              <SvgIcon
                v-if="preset.textIcon"
                :source="preset.textIcon"
                :label="preset.label"
                auto-width
                class="h-3.5 max-w-[64px]"
              />
              <span v-else>{{ preset.label }}</span>
            </button>
            <button
              type="button"
              class="flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-[12px] text-muted hover:border-accent/50 hover:text-text"
              @click="resetProviderForm"
            >
              <Icon name="plus" :size="11" />
              自定义
            </button>
          </div>
        </div>

        <div>
          <p class="mb-1.5 text-[12px] font-medium text-muted">图标</p>
          <div class="flex flex-wrap items-center gap-2 rounded-lg bg-surface px-2.5 py-2">
            <span class="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-lg bg-raised">
              <img
                v-if="providerIconUrl(providerForm)"
                :src="providerIconUrl(providerForm)!"
                :alt="providerForm.name || '服务商图标'"
                class="h-full w-full object-contain"
              />
              <SvgIcon
                v-else-if="providerIcon(providerForm)"
                :source="providerIcon(providerForm)!"
                :label="providerForm.name || '服务商图标'"
                class="h-5 w-5"
              />
              <Icon v-else name="sparkles" :size="18" class="text-mention" />
            </span>
            <Button
              size="sm"
              variant="ghost"
              icon="plus"
              :loading="uploadingIcon"
              :disabled="uploadingIcon || fetchingIcon"
              @click="pickIconFile"
            >
              上传图标
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon="globe"
              :loading="fetchingIcon"
              :disabled="uploadingIcon || fetchingIcon"
              @click="fetchFormIcon"
            >
              从网站获取
            </Button>
            <Button
              v-if="providerForm.iconUrl"
              size="sm"
              variant="ghost"
              icon="close"
              :disabled="uploadingIcon || fetchingIcon"
              @click="providerForm.iconUrl = null"
            >
              移除
            </Button>
            <p class="text-[11px] text-muted">按 Base URL 抓取站点图标，也可上传本地图片；保存后生效</p>
          </div>
          <input
            ref="iconInput"
            type="file"
            accept="image/*"
            class="hidden"
            @change="onIconFileChange"
          />
        </div>

        <div class="space-y-2">
          <div class="flex items-center justify-between">
            <p class="text-[12px] font-medium text-muted">API Key</p>
            <Button size="sm" variant="ghost" icon="plus" @click="addProviderKey">添加 Key</Button>
          </div>
          <p class="text-[11px] text-muted">
            每把 Key 只服务它绑定的模型，绑定为空就是兜底；优先级数字小的先用，同优先级轮流用。服务端加密存储，不回显。
          </p>

          <div
            v-if="keyDrafts.length === 0"
            class="rounded-lg border border-dashed border-line px-2.5 py-2 text-[11px] text-muted"
          >
            还没有 Key。本地端点（如 Ollama）不用 Key，直接保存即可。
          </div>

          <div
            v-for="(draft, index) in keyDrafts"
            :key="draft.id ?? `new-${index}`"
            class="space-y-2 rounded-lg bg-raised px-2.5 py-2"
          >
            <div class="flex flex-wrap items-center gap-2">
              <TextInput v-model="draft.label" class="w-40" placeholder="标签，如 主力" />
              <NumberInput
                class="w-20"
                size="sm"
                :min="0"
                :max="99"
                :model-value="draft.priority"
                title="数字越小越先用；同优先级轮流"
                @update:model-value="draft.priority = $event ?? 0"
              />
              <span class="text-[11px] text-muted">优先级</span>
              <Switch
                :model-value="draft.enabled"
                :aria-label="`启用 ${draft.label} 这把 Key`"
                @update:model-value="draft.enabled = $event"
              />
              <IconButton
                icon="trash"
                :size="14"
                label="删除这把 Key"
                @click="removeProviderKey(index)"
              />
            </div>

            <TextInput
              v-model="draft.apiKey"
              type="password"
              autocomplete="off"
              spellcheck="false"
              :placeholder="draft.masked ? `已保存 ${draft.masked}，留空不改` : 'sk-...'"
              @keydown.enter.prevent="submitOnApiKeyEnter"
            />

            <div class="flex flex-wrap items-center gap-1.5">
              <span class="text-[11px] text-muted">
                {{
                  draft.models.length === 0
                    ? '绑定：兜底全部模型'
                    : `绑定：${draft.models.length} 个模型`
                }}
              </span>
              <Button icon="refresh"
                size="sm"
                variant="ghost"
                :loading="draft.fetching"
                :disabled="draft.fetching"
                @click="fetchKeyModels(draft)"
              >
                拉取模型并绑定
              </Button>
              <Button v-if="draft.id && draft.masked && !draft.apiKey.trim()" icon="plug" size="sm" variant="ghost"
                :disabled="testing" title="只用已保存的地址和模型测试这把 Key，不会切换到其他 Key"
                @click="testSavedKey(draft.id)">
                测试已保存的 Key
              </Button>
              <Button
                v-if="draft.models.length > 0"
                size="sm"
                variant="ghost"
                icon="restore"
                @click="clearKeyModels(draft)"
              >
                改回兜底
              </Button>
            </div>

            <div v-if="draft.models.length > 0" class="flex flex-wrap gap-1">
              <span
                v-for="model in draft.models"
                :key="model"
                class="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] text-muted"
              >
                {{ model }}
                <button
                  type="button"
                  class="text-muted transition-colors hover:text-danger"
                  :aria-label="`从绑定里移除 ${model}`"
                  @click="removeKeyModel(draft, model)"
                >
                  ×
                </button>
              </span>
            </div>
          </div>
        </div>

        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="名称" for-id="provider-name">
            <TextInput id="provider-name" v-model="providerForm.name" placeholder="如 中转站" />
          </Field>
          <Field label="模型" for-id="provider-model">
            <ModelPicker
              id="provider-model"
              v-model="providerForm.model"
              :models="formSelectableModels()"
              :provider="providerForm"
              placeholder="选择或输入模型名"
            />
          </Field>
        </div>

        <Field label="Base URL" for-id="provider-base-url">
          <TextInput
            id="provider-base-url"
            v-model="providerForm.baseUrl"
            placeholder="https://api.openai.com/v1"
            spellcheck="false"
          />
        </Field>

        <div>
          <div class="mb-1.5 flex items-center justify-between">
            <p class="text-[12px] font-medium text-muted">AI 列表</p>
            <Button icon="arrowUp"
              size="sm"
              variant="ghost"
              :loading="importingModels"
              :disabled="importingModels"
              @click="importFormModels"
            >
              导入模型列表
            </Button>
          </div>
          <p class="mb-2 text-[11px] text-muted">
            关闭的 AI 不可被角色或会话选用；上下文窗口与价格（元 / 百万 token）都按模型配置，缓存价未配置时缓存部分按输入价计。
          </p>
          <div v-if="(providerForm.models ?? []).length > 0" class="space-y-1.5">
            <div
              v-for="(entry, index) in providerForm.models"
              :key="entry.model"
              class="space-y-1.5 rounded-lg bg-raised px-2.5 py-2"
            >
              <div class="flex items-center gap-2">
                <span class="grid h-4 w-4 shrink-0 place-items-center">
                  <SvgIcon
                    v-if="modelIcon(entry.model)"
                    :source="modelIcon(entry.model)!"
                    :label="entry.model"
                    class="h-4 w-4"
                  />
                  <Icon v-else name="sparkles" :size="13" class="text-muted" />
                </span>
                <span
                  class="min-w-0 flex-1 truncate text-[12px]"
                  :class="entry.enabled ? 'text-text' : 'text-muted line-through'"
                  :title="entry.model"
                >
                  {{ entry.model }}
                </span>
                <Switch
                  :model-value="entry.enabled"
                  :aria-label="`启用 ${entry.model}`"
                  @update:model-value="entry.enabled = $event"
                />
                <IconButton
                  icon="trash"
                  :size="14"
                  label="从 AI 列表移除"
                  @click="removeFormModel(index)"
                />
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <NumberInput
                  class="w-28"
                  size="sm"
                  :min="256"
                  :step="1000"
                  allow-empty
                  :model-value="entry.contextWindow ?? null"
                  placeholder="窗口 128k"
                  title="这个模型的上下文窗口（token 数），调试模式的上下文水位按它计算"
                  @update:model-value="entry.contextWindow = $event"
                />
                <NumberInput
                  class="w-28"
                  size="sm"
                  :integer="false"
                  :min="0"
                  :step="0.1"
                  allow-empty
                  :model-value="entry.priceInput"
                  placeholder="输入价"
                  title="输入价格（元 / 百万 token），用于共享模式计费"
                  @update:model-value="entry.priceInput = $event"
                />
                <NumberInput
                  class="w-28"
                  size="sm"
                  :integer="false"
                  :min="0"
                  :step="0.1"
                  allow-empty
                  :model-value="entry.priceCached"
                  placeholder="缓存价"
                  title="缓存命中价格（元 / 百万 token），未配置时缓存部分按输入价计"
                  @update:model-value="entry.priceCached = $event"
                />
                <NumberInput
                  class="w-28"
                  size="sm"
                  :integer="false"
                  :min="0"
                  :step="0.1"
                  allow-empty
                  :model-value="entry.priceOutput"
                  placeholder="输出价"
                  title="输出价格（元 / 百万 token），用于共享模式计费"
                  @update:model-value="entry.priceOutput = $event"
                />
              </div>
              <Button v-if="canSuggestPrice(entry)" size="sm" variant="secondary" icon="download" :disabled="priceStates.get(entry)?.loading" @click="suggestPrice(entry)">{{ priceStates.get(entry)?.loading ? '查询中…' : '从价格速查带入' }}</Button>
              <p v-if="priceStates.get(entry)?.message" role="status" class="text-[11px] text-muted">{{ priceStates.get(entry)?.message }}</p>
            </div>
          </div>
          <p v-else class="mb-2 rounded-lg border border-dashed border-line px-2.5 py-2 text-[11px] text-muted">
            列表为空：点「导入模型列表」拉取这个端点支持的 AI，或手动添加。
          </p>
          <ConfirmDialog :open="!!pricePending" title="核对价格速查结果" confirm-text="填入空白价格" tone="primary" @update:open="pricePending = null" @confirm="applyPrice">
            <p v-if="pricePending" class="text-sm">{{ pricePending.model }}：输入 {{ pricePending.suggestion.input }}、输出 {{ pricePending.suggestion.output }}、缓存命中 {{ pricePending.suggestion.cached ?? '未提供' }} 元 / 百万 token。已有价格保留。核对日期：{{ pricePending.suggestion.checked }}。来源：<a :href="pricePending.suggestion.source" target="_blank" rel="noopener noreferrer">官方定价页</a>（价格速查）</p>
          </ConfirmDialog>
          <div class="mt-2 flex items-center gap-1.5">
            <TextInput
              v-model="manualModelDraft"
              placeholder="手动添加模型名，如 gpt-6.3-astra"
              spellcheck="false"
              @keydown.enter.prevent="addManualModel"
            />
            <Button size="sm" variant="secondary" icon="plus" @click="addManualModel">添加</Button>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
          <Button icon="plug" size="sm" variant="ghost" :loading="testing" @click="testConnection">
            {{ testing ? '测试中…' : '测试连接' }}
          </Button>
          <Button icon="close" size="sm" variant="ghost" @click="cancelProviderForm">
            取消
          </Button>
          <Button icon="check" size="sm" variant="primary" :loading="savingProvider" @click="saveProvider">
            {{ fetchingModels ? '获取模型中…' : editingProvider ? '保存修改' : '保存服务商' }}
          </Button>
        </div>
      </div>

      <p v-if="loading" class="py-2 text-[12px] text-muted">读取中…</p>
      <p v-else-if="providers.length === 0" class="py-2 text-[12px] text-muted">
        还没有服务商，先添加一个 OpenAI 兼容端点。
      </p>

      <div v-else class="space-y-2">
        <div
          v-for="provider in providers"
          :key="provider.id"
          class="flex flex-wrap items-center gap-2 rounded-lg bg-raised px-3 py-2"
          :class="editingProviderId === provider.id ? 'bg-accent-soft' : ''"
        >
          <span class="grid h-7 w-7 shrink-0 place-items-center overflow-hidden rounded-md bg-surface">
            <img
              v-if="providerIconUrl(provider)"
              :src="providerIconUrl(provider)!"
              :alt="provider.name"
              class="h-full w-full object-contain"
            />
            <SvgIcon
              v-else-if="providerIcon(provider)"
              :source="providerIcon(provider)!"
              :label="provider.name"
              class="h-4 w-4"
            />
            <Icon v-else name="sparkles" :size="14" class="text-mention" />
          </span>

          <div class="min-w-[150px] flex-1">
            <p class="flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-text-strong">
              {{ provider.name }}
              <span
                v-if="!provider.apiKeyMasked"
                class="rounded bg-danger/10 px-1.5 text-[10px] font-normal text-danger"
                title="没有可用的密钥：点编辑补一把 Key；如果刚保存过，可能是服务端加密密钥变动导致解密失败"
              >
                未配置密钥
              </span>
              <span
                v-if="provider.balance"
                class="rounded bg-success/10 px-1.5 text-[10px] font-normal text-success"
              >
                余额 {{ balanceText(provider) }}
              </span>
              <span
                v-if="enabledCountOf(provider)"
                class="rounded bg-accent/10 px-1.5 text-[10px] font-normal text-accent"
                title="AI 列表里启用的模型数"
              >
                AI {{ enabledCountOf(provider)!.enabled }}/{{ enabledCountOf(provider)!.total }}
              </span>
              <span
                v-if="(provider.apiKeys ?? []).length > 0"
                class="rounded bg-surface px-1.5 text-[10px] font-normal text-muted"
                title="这个服务商配置的 API Key 数量；每把 Key 各自绑定模型"
              >
                Key {{ (provider.apiKeys ?? []).length }}
              </span>
            </p>
            <div class="flex min-w-0 items-center gap-1.5 text-[11px] text-muted">
              <span class="truncate">{{ provider.model }} · {{ provider.baseUrl }}</span>
              <span
                v-if="contextWindowOf(provider)"
                class="shrink-0 rounded bg-surface px-1.5 text-[10px]"
                title="主模型的上下文窗口；在编辑里的 AI 列表按模型配置"
              >
                窗口 {{ formatWindow(contextWindowOf(provider)!) }}
              </span>
            </div>
          </div>

          <Button
            variant="ghost"
            size="sm"
            icon="edit"
            title="编辑服务商"
            aria-label="编辑服务商"
            @click="startEditProvider(provider)"
          />
          <Button
            variant="ghost"
            size="sm"
            icon="refresh"
            :loading="Boolean(refreshingProviders[provider.id])"
            :disabled="Boolean(refreshingProviders[provider.id])"
            title="刷新模型列表与余额"
            aria-label="刷新模型列表与余额"
            @click="refreshProvider(provider)"
          />
          <Button
            variant="ghost"
            size="sm"
            icon="trash"
            class="hover:!bg-danger/10 hover:!text-danger"
            title="删除服务商"
            aria-label="删除服务商"
            @click="pendingRemoveProvider = provider"
          />
        </div>
      </div>
      </template>
    </SettingsCard>

    <SettingsBlock title="模型选择" />
    <SettingsCard
      id="defaultModels"
      title="默认模型"
      description="角色没有单独指定模型时按这里调用，识别图片、记记忆、发动态也可以各用各的模型"
      icon="cpu"
    >
      <template #actions>
        <AdvancedModeToggle :model-value="modelAdvanced" @update:model-value="modelAdvanced = $event" />
      </template>

      <SettingRow
        stacked
        label="主模型"
        description="角色没单独指定服务商和模型时，聊天回复用它"
      >
        <GlobalModelPicker
          class="min-w-0 max-w-[420px] flex-1"
          :model-value="modelSlots.default.model"
          :provider-id="modelSlots.default.providerId"
          :providers="providers"
          :models-by-provider="modelCache"
          allow-none
          placeholder="搜索或选择模型"
          @select="(value) => onSlotPick('default', value)"
        />
      </SettingRow>

      <SettingRow
        stacked
        label="识图模型"
        description="把聊天图片转成文字描述，帮不支持看图的模型理解图片"
      >
        <GlobalModelPicker
          class="min-w-0 max-w-[420px] flex-1"
          :model-value="modelSlots.vision.model"
          :provider-id="modelSlots.vision.providerId"
          :providers="providers"
          :models-by-provider="modelCache"
          allow-none
          placeholder="搜索或选择识图模型"
          @select="(value) => onSlotPick('vision', value)"
        />
      </SettingRow>

      <template v-if="modelAdvanced">
        <SettingRow
          stacked
          label="记忆模型"
          description="对话记忆压缩用的模型，可以选个便宜快速的"
        >
          <GlobalModelPicker
            class="min-w-0 max-w-[420px] flex-1"
            :model-value="modelSlots.memory.model"
            :provider-id="modelSlots.memory.providerId"
            :providers="providers"
            :models-by-provider="modelCache"
            allow-none
            placeholder="搜索或选择模型"
            @select="(value) => onSlotPick('memory', value)"
          />
        </SettingRow>

        <SettingRow
          stacked
          label="向量模型"
          description="记忆检索用的 embedding 模型，留空则按关键词与重要度检索"
        >
          <GlobalModelPicker
            class="min-w-0 max-w-[420px] flex-1"
            :model-value="modelSlots.embedding.model"
            :provider-id="modelSlots.embedding.providerId"
            :providers="providers"
            :models-by-provider="modelCache"
            allow-none
            placeholder="搜索或选择向量模型"
            @select="(value) => onSlotPick('embedding', value)"
          />
        </SettingRow>

        <SettingRow
          stacked
          label="动态模型"
          description="角色自动发动态、评论动态用的模型"
        >
          <GlobalModelPicker
            class="min-w-0 max-w-[420px] flex-1"
            :model-value="modelSlots.moments.model"
            :provider-id="modelSlots.moments.providerId"
            :providers="providers"
            :models-by-provider="modelCache"
            allow-none
            placeholder="搜索或选择模型"
            @select="(value) => onSlotPick('moments', value)"
          />
        </SettingRow>
      </template>

      <p v-if="modelSlotError" class="mt-1 text-[11px] text-danger"><ErrorText :error="modelSlotError" /></p>
      <p v-else-if="modelSlotSaving" class="mt-1 text-[11px] text-muted">保存中…</p>
      <p v-else-if="modelSlotSaved" class="mt-1 text-[11px] text-success">已保存</p>
    </SettingsCard>

    <SettingsCard
      id="context"
      title="上下文与输入"
      description="每轮请求都要重发规则、人设、记忆和历史。调低这里能直接省钱提速，代价是角色记得的细节变少。"
      icon="memory"
    >
      <template #actions>
        <AdvancedModeToggle :model-value="contextAdvanced" @update:model-value="contextAdvanced = $event" />
      </template>

      <SettingRow
        v-if="!contextAdvanced"
        stacked
        label="窗口档位"
        description="经济最省，适合日常闲聊；均衡是默认；完整对齐旧版本；长文与超长留给长对话和长文档。切档会覆盖手改过的数值。"
      >
        <PresetSlider
          aria-label="上下文窗口档位"
          :steps="contextSteps"
          :model-value="contextLimits.tier"
          @update:model-value="onContextTier"
        />
      </SettingRow>

      <template v-if="contextAdvanced">
        <SettingRow
          label="历史消息条数"
          description="每次请求带上最近多少条消息，更早的直接不给模型看"
        >
          <NumberInput
            class="w-24"
            size="sm"
            :min="2"
            :max="200"
            :model-value="contextLimits.historyMessages"
            suffix="条"
            @update:model-value="updateContextLimit('historyMessages', $event)"
          />
        </SettingRow>

        <SettingRow
          label="历史 token 预算"
          description="历史部分最多占多少 token，超出就从最旧的开始丢"
        >
          <NumberInput
            class="w-28"
            size="sm"
            :min="200"
            :max="64000"
            :step="100"
            :model-value="contextLimits.historyTokens"
            @update:model-value="updateContextLimit('historyTokens', $event)"
          />
        </SettingRow>

        <SettingRow
          label="角色提示词预算"
          description="人设、说话风格、示例对话、历史后指令合计的上限；写太长的人设会被截断"
        >
          <NumberInput
            class="w-28"
            size="sm"
            :min="200"
            :max="64000"
            :step="100"
            :model-value="contextLimits.personaTokens"
            @update:model-value="updateContextLimit('personaTokens', $event)"
          />
        </SettingRow>

        <SettingRow
          label="记忆预算"
          description="长期画像、近期摘要、记忆条目合计的上限；调到 0 就是完全不注入记忆"
        >
          <NumberInput
            class="w-28"
            size="sm"
            :min="0"
            :max="16000"
            :step="100"
            :model-value="contextLimits.memoryTokens"
            @update:model-value="updateContextLimit('memoryTokens', $event)"
          />
        </SettingRow>

        <SettingRow
          label="外部资料预算"
          description="网页搜索、B 站内容、链接正文合计的上限；调到 0 就是只靠模型自己的知识"
        >
          <NumberInput
            class="w-28"
            size="sm"
            :min="0"
            :max="32000"
            :step="100"
            :model-value="contextLimits.connectorTokens"
            @update:model-value="updateContextLimit('connectorTokens', $event)"
          />
        </SettingRow>
      </template>

      <p class="mt-2 text-[11px] text-muted">
        单轮输入上限约 {{ contextCeiling.toLocaleString() }} token（不含工具定义与固定提示词）
        <span v-if="!contextAdvanced">；想逐项微调，打开右上角的高级模式。</span>
      </p>
      <p v-if="contextError" class="mt-1 text-[11px] text-danger"><ErrorText :error="contextError" /></p>
      <p v-else-if="contextSaving" class="mt-1 text-[11px] text-muted">保存中…</p>
      <p v-else-if="contextSaved" class="mt-1 text-[11px] text-success">已保存</p>
    </SettingsCard>

    <SettingsBlock title="回复行为" />
    <SettingsCard id="reply" title="回复与调试" description="即时生效，无需保存" icon="message">
      <SettingRow
        label="AI 回复流式输出"
        description="回复逐字生成，像打字一样实时显示。关闭后只要开了「回复分段」，切好的一段仍会立刻显示。"
      >
        <template #hint>
          <p v-if="streamError" class="mt-1 text-[11px] text-danger"><ErrorText :error="streamError" /></p>
          <p v-else-if="streamSaving" class="mt-1 text-[11px] text-muted">保存中…</p>
          <p v-else-if="streamSaved" class="mt-1 text-[11px] text-success">已保存</p>
        </template>
        <Switch
          :model-value="streamEnabled"
          aria-label="AI 回复流式输出"
          @update:model-value="
            (value) => {
              streamEnabled = value
              saveStream()
            }
          "
        />
      </SettingRow>

      <SettingRow
        label="显示 AI 调试信息"
        description="会话底部显示缓存命中率、token 消耗与上下文水位；群聊里能看到每个 AI 成员的决策过程。仅本机可见。"
      >
        <template #hint>
          <p v-if="debugError" class="mt-1 text-[11px] text-danger"><ErrorText :error="debugError" /></p>
          <p v-else-if="debugSaving" class="mt-1 text-[11px] text-muted">保存中…</p>
          <p v-else-if="debugSaved" class="mt-1 text-[11px] text-success">已保存</p>
        </template>
        <Switch
          :model-value="debugMode"
          aria-label="显示 AI 调试信息"
          @update:model-value="
            (value) => {
              debugMode = value
              saveDebugMode()
            }
          "
        />
      </SettingRow>

      <SettingRow
        label="GalGame 模式"
        description="每轮 AI 回复结束后，在输入框上方自动生成几条可以直接发送的快捷回复；点击即发出。"
      >
        <template #hint>
          <p v-if="galgameError" class="mt-1 text-[11px] text-danger"><ErrorText :error="galgameError" /></p>
          <p v-else-if="galgameSaving" class="mt-1 text-[11px] text-muted">保存中…</p>
          <p v-else-if="galgameSaved" class="mt-1 text-[11px] text-success">已保存</p>
        </template>
        <Switch
          :model-value="galgameEnabled"
          aria-label="GalGame 模式"
          @update:model-value="
            (value) => {
              galgameEnabled = value
              saveGalgame()
            }
          "
        />
      </SettingRow>

      <SettingRow
        label="把 AI 回复拆成多条消息"
        description="按正则找断点，默认在句号、感叹号、问号和换行处拆开；空行会被去掉。关掉后整段作为一条消息发出。"
      >
        <template #hint>
          <p v-if="segmentError" class="mt-1 text-[11px] text-danger"><ErrorText :error="segmentError" /></p>
          <p v-else-if="segmentSaving" class="mt-1 text-[11px] text-muted">保存中…</p>
          <p v-else-if="segmentSaved" class="mt-1 text-[11px] text-success">已保存</p>
        </template>
        <Switch
          :model-value="segmentEnabled"
          aria-label="把 AI 回复拆成多条消息"
          @update:model-value="
            (value) => {
              segmentEnabled = value
              saveSegment()
            }
          "
        />
      </SettingRow>

      <div v-if="segmentEnabled" class="border-t border-line pt-3">
        <Field label="分隔符正则" for-id="segment-pattern">
          <TextInput
            id="segment-pattern"
            :model-value="segmentPattern"
            mono
            placeholder="[。！？!?\n]"
            spellcheck="false"
            @update:model-value="segmentPattern = $event"
            @change="saveSegment"
          />
        </Field>
      </div>
    </SettingsCard>

    <TypeToConfirmDialog
      :open="Boolean(pendingRemoveProvider)"
      title="删除这个服务商？"
      description="角色如果在用它，需要改到其它服务商后才能继续聊天。服务端保存的密钥也会一并清除。此操作不可撤销。"
      :confirm-text="pendingRemoveProvider?.name ?? ''"
      subject-label="服务商名称"
      confirm-label="删除服务商"
      :loading="removingProvider"
      @update:open="(value) => !value && (pendingRemoveProvider = null)"
      @confirm="removeProvider"
    />
  </div>
</template>
