<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { Connector, ConnectorPluginView, ConnectorType, RssFeed } from '@nenochat/shared'
import SvgIcon from '@/components/ui/SvgIcon.vue'
import Icon from '@/components/ui/Icon.vue'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import Field from '@/components/ui/form/Field.vue'
import TextInput from '@/components/ui/form/TextInput.vue'
import Textarea from '@/components/ui/form/Textarea.vue'
import NumberInput from '@/components/ui/form/NumberInput.vue'
import Select from '@/components/ui/form/Select.vue'
import Button from '@/components/ui/form/Button.vue'
import Switch from '@/components/ui/form/Switch.vue'
import Alert from '@/components/ui/form/Alert.vue'
import ConfirmDialog from '@/components/ui/form/ConfirmDialog.vue'
import { connectorApi } from '@/api/connectors'
import {
  CONNECTOR_FEATURE_HINTS,
  CONNECTOR_PRESETS,
  filterConnectorPresets,
  pluginPresetOf,
  type ConnectorFeature,
  type ConnectorPreset,
} from '@/config/connectors'
import { useAiStore } from '@/stores/ai'
import { useConnectorsStore } from '@/stores/connectors'

const ai = useAiStore()
const connectorStore = useConnectorsStore()

const connectors = computed(() => connectorStore.items)
const loading = ref(true)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)

const activePreset = ref<ConnectorPreset | null>(null)
const editingId = ref<string | null>(null)
const saving = ref(false)
const testingId = ref<string | null>(null)
const togglingId = ref<string | null>(null)
const pendingRemove = ref<Connector | null>(null)
const removing = ref(false)

/** 外部连接器插件目录（服务端下发）与导入开关 */
const plugins = ref<ConnectorPluginView[]>([])
const importEnabled = ref(false)
const importing = ref(false)
const importInput = ref<HTMLInputElement | null>(null)
const pendingUninstall = ref<ConnectorPluginView | null>(null)
const uninstalling = ref(false)
/** 动态表单：键由插件清单的 config / secrets 声明决定，值类型随之变化 */
const pluginForm = ref<Record<string, any>>({})
const pluginSecrets = ref<Record<string, string>>({})

const form = ref({
  name: '',
  mode: 'tool' as 'tool' | 'keyword',
  apiKey: '',
  cookie: '',
  baseUrl: '',
  count: 5 as number | null,
  maxComments: 8 as number | null,
  location: '',
  latitude: null as number | null,
  longitude: null as number | null,
  weatherAlways: false,
  weatherOnUserMessage: false,
  weatherOnMention: true,
  ttsVoice: 'mimo_default',
  ttsInstruction: '',
  /** 发语音概率按百分比填写，保存时换算成 0-1 */
  voiceProbability: 0 as number | null,
  voiceTool: false,
  asrEnabled: true,
  asrLanguage: 'auto' as 'auto' | 'zh' | 'en',
})

/** 调用方式二选一：工具模式交给 AI 的 function calling，关键词模式由服务端按命中自动触发 */
const MODE_OPTIONS = [
  { value: 'tool', label: '工具模式（AI 按需调用）' },
  { value: 'keyword', label: '关键词模式（自动触发）' },
]

const MODE_HINTS: Record<string, string> = {
  deepseek_search:
    '工具模式：AI 自己决定什么时候联网搜索、读网页。关键词模式：你说「搜索 / 查一下 / 最新」时才自动联网。',
  heweather: '工具模式：AI 觉得需要天气时调用。关键词模式：按下面的开关自动注入天气。',
  bilibili: '工具模式：AI 需要时才读视频。关键词模式：消息里带 B 站链接就自动抓取。',
  mimo: '工具模式：AI 主动调 send_voice 发语音。关键词模式：按概率与 [[voice]] 标记发语音。语音识别只作用于输入框，不参与触发。',
  rsshub: '',
}

/** MiMo 预置音色：与官方预置音色列表一致，mimo_default 在中国集群映射为「冰糖」 */
const MIMO_VOICES = [
  { value: 'mimo_default', label: 'MiMo 默认（冰糖）' },
  { value: '冰糖', label: '冰糖 · 中文女声' },
  { value: '茉莉', label: '茉莉 · 中文女声' },
  { value: '苏打', label: '苏打 · 中文男声' },
  { value: '白桦', label: '白桦 · 中文男声' },
  { value: 'Mia', label: 'Mia · 英文女声' },
  { value: 'Chloe', label: 'Chloe · 英文女声' },
  { value: 'Milo', label: 'Milo · 英文男声' },
  { value: 'Dean', label: 'Dean · 英文男声' },
]

/** MiMo ASR 识别语种：不知道就交给模型自动判断 */
const ASR_LANGUAGES = [
  { value: 'auto', label: '自动识别' },
  { value: 'zh', label: '中文' },
  { value: 'en', label: '英文' },
]

function connectorOf(type: ConnectorType): Connector | null {
  return connectors.value.find((item) => item.type === type) ?? null
}

function pluginOf(type: ConnectorType): ConnectorPluginView | null {
  return plugins.value.find((item) => item.id === type) ?? null
}

/** 外部插件卡片与内置预置一起参与搜索与筛选 */
const allPresets = computed<ConnectorPreset[]>(() => [
  ...CONNECTOR_PRESETS,
  ...plugins.value.filter((plugin) => plugin.kind === 'external').map(pluginPresetOf),
])

/** 当前编辑的是外部插件时，它的清单；内置连接器为 null */
const activePlugin = computed(() =>
  activePreset.value?.kind === 'external' ? pluginOf(activePreset.value.type) : null,
)

/** 只有插件同时声明了两种调用方式时才让用户选 */
const showModeField = computed(() => {
  const preset = activePreset.value
  if (!preset) return false
  if (preset.kind === 'external') return (pluginOf(preset.type)?.modes.length ?? 1) > 1
  return preset.type !== 'rsshub'
})

const connectorQuery = ref('')
/** 点选的功能标签：与搜索词叠加过滤，再点一次取消 */
const activeFeature = ref<ConnectorFeature | null>(null)

function toggleFeature(feature: ConnectorFeature): void {
  activeFeature.value = activeFeature.value === feature ? null : feature
}

/** 按名称、描述、功能标签与能力标签过滤连接器卡片 */
const filteredPresets = computed(() =>
  filterConnectorPresets(allPresets.value, connectorQuery.value, activeFeature.value),
)

/* ------------------------ RSS 订阅源 ------------------------ */

const rssFeeds = ref<RssFeed[]>([])
const feedFormOpen = ref(false)
const feedEditingId = ref<string | null>(null)
const feedSaving = ref(false)
const feedPollingId = ref<string | null>(null)
const feedRemoving = ref(false)
const pendingFeedRemove = ref<RssFeed | null>(null)
const feedForm = ref({
  name: '',
  url: '',
  personaId: '',
  intervalMinutes: 30,
  keywords: '',
})

const rssConnector = computed(() => connectorOf('rsshub'))
const personaOptions = computed(() =>
  ai.userPersonas.map((persona) => ({ value: persona.id, label: persona.name })),
)

async function loadFeeds(): Promise<void> {
  try {
    rssFeeds.value = (await connectorApi.rssFeeds()).feeds
  } catch {
    // RSS 连接器还没配好时忽略，不打扰其他连接器的错误提示
  }
}

function openFeedForm(feed?: RssFeed): void {
  feedEditingId.value = feed?.id ?? null
  feedForm.value = feed
    ? {
        name: feed.name,
        url: feed.url,
        personaId: feed.personaId,
        intervalMinutes: feed.intervalMinutes,
        keywords: feed.keywords.join(', '),
      }
    : {
        name: '',
        url: '',
        personaId: personaOptions.value[0]?.value ?? '',
        intervalMinutes: 30,
        keywords: '',
      }
  feedFormOpen.value = true
  error.value = null
  notice.value = null
}

async function saveFeed(): Promise<void> {
  const name = feedForm.value.name.trim()
  const url = feedForm.value.url.trim()
  if (!name) {
    error.value = '给这个源起个名字'
    return
  }
  if (!url) {
    error.value = '填写订阅地址，或 / 开头的 RSSHub 路由'
    return
  }
  if (!feedForm.value.personaId) {
    error.value = '选一个接收话题的角色'
    return
  }

  feedSaving.value = true
  error.value = null
  notice.value = null
  try {
    const payload = {
      name,
      url,
      personaId: feedForm.value.personaId,
      intervalMinutes: feedForm.value.intervalMinutes ?? 30,
      keywords: feedForm.value.keywords.trim() || null,
    }
    if (feedEditingId.value) await connectorApi.updateRssFeed(feedEditingId.value, payload)
    else await connectorApi.createRssFeed(payload)
    await loadFeeds()
    feedFormOpen.value = false
    notice.value = `${name} 已保存，后台会按间隔自动抓取`
  } catch (e) {
    error.value = e instanceof Error ? e.message : '保存订阅源失败'
  } finally {
    feedSaving.value = false
  }
}

function replaceFeed(next: RssFeed): void {
  const index = rssFeeds.value.findIndex((item) => item.id === next.id)
  if (index >= 0) rssFeeds.value[index] = next
  else rssFeeds.value.push(next)
}

async function pollFeed(feed: RssFeed): Promise<void> {
  error.value = null
  notice.value = null
  feedPollingId.value = feed.id
  try {
    const result = await connectorApi.pollRssFeed(feed.id)
    replaceFeed(result.feed)
    const message = `${result.feed.name}：${result.feed.lastPollMessage ?? '已拉取'}`
    if (result.feed.lastPollOk) notice.value = message
    else error.value = message
  } catch (e) {
    error.value = e instanceof Error ? e.message : '拉取失败'
  } finally {
    feedPollingId.value = null
  }
}

async function toggleFeed(feed: RssFeed, enabled: boolean): Promise<void> {
  error.value = null
  try {
    const result = await connectorApi.updateRssFeed(feed.id, { enabled })
    replaceFeed(result.feed)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '切换订阅源状态失败'
  }
}

async function removeFeed(): Promise<void> {
  const target = pendingFeedRemove.value
  if (!target) return
  feedRemoving.value = true
  error.value = null
  try {
    await connectorApi.removeRssFeed(target.id)
    rssFeeds.value = rssFeeds.value.filter((item) => item.id !== target.id)
    if (feedEditingId.value === target.id) feedFormOpen.value = false
    pendingFeedRemove.value = null
    notice.value = '订阅源已删除'
  } catch (e) {
    error.value = e instanceof Error ? e.message : '删除订阅源失败'
  } finally {
    feedRemoving.value = false
  }
}

function feedPollText(feed: RssFeed): string {
  if (!feed.lastPollAt) return '还没拉取过'
  const time = new Date(feed.lastPollAt)
  const stamp = `${time.getMonth() + 1}/${time.getDate()} ${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`
  return `上次拉取 ${stamp} · ${feed.lastPollMessage ?? (feed.lastPollOk ? '成功' : '失败')}`
}

function personaNameOf(feed: RssFeed): string {
  return ai.personas.find((persona) => persona.id === feed.personaId)?.name ?? '角色已删除'
}

const editingConnector = computed(() =>
  editingId.value ? (connectors.value.find((item) => item.id === editingId.value) ?? null) : null,
)

async function load(): Promise<void> {
  loading.value = true
  try {
    await connectorStore.load(true)
    if (connectorStore.error) error.value = connectorStore.error
    await loadPlugins()
  } finally {
    loading.value = false
  }
}

async function loadPlugins(): Promise<void> {
  try {
    const result = await connectorApi.plugins()
    plugins.value = result.plugins
    importEnabled.value = result.importEnabled
  } catch {
    // 插件目录不可用时不影响内置连接器的展示
    plugins.value = []
    importEnabled.value = false
  }
}

/** 按块转 base64：直接对整包做 String.fromCharCode(...bytes) 会撑爆调用栈 */
async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const chunk = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
  }
  return btoa(binary)
}

/** 读取 zip 包并转成 base64 上传；服务端会校验清单与入口模块 */
async function onImportFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (!importEnabled.value) {
    error.value = '服务端已关闭外部连接器导入，请管理员在后台「服务器设置」中开启'
    return
  }
  importing.value = true
  error.value = null
  notice.value = null
  try {
    const base64 = await fileToBase64(file)
    const result = await connectorApi.importPlugin({ package: base64 })
    await loadPlugins()
    notice.value = `${result.plugin.name} v${result.plugin.version} 已导入`
  } catch (e) {
    error.value = e instanceof Error ? e.message : '导入失败'
  } finally {
    importing.value = false
  }
}

async function uninstallPlugin(): Promise<void> {
  const target = pendingUninstall.value
  if (!target) return
  uninstalling.value = true
  error.value = null
  notice.value = null
  try {
    await connectorApi.uninstallPlugin(target.id)
    await loadPlugins()
    await connectorStore.load(true)
    pendingUninstall.value = null
    if (activePreset.value?.type === target.id) closeForm()
    notice.value = `${target.name} 已卸载`
  } catch (e) {
    error.value = e instanceof Error ? e.message : '卸载失败'
  } finally {
    uninstalling.value = false
  }
}

function openForm(preset: ConnectorPreset): void {
  const existing = connectorOf(preset.type)
  activePreset.value = preset
  editingId.value = existing?.id ?? null
  form.value = {
    name: existing?.name ?? preset.name,
    mode: existing?.config.mode === 'keyword' ? 'keyword' : 'tool',
    apiKey: '',
    cookie: '',
    baseUrl: existing?.config.baseUrl ?? '',
    count: existing?.config.count ?? 5,
    maxComments: existing?.config.maxComments ?? 8,
    location: existing?.config.location ?? '',
    latitude: existing?.config.latitude ?? null,
    longitude: existing?.config.longitude ?? null,
    weatherAlways: existing?.config.weatherAlways ?? false,
    weatherOnUserMessage: existing?.config.weatherOnUserMessage ?? false,
    weatherOnMention: existing?.config.weatherOnMention ?? true,
    ttsVoice: existing?.config.ttsVoice ?? 'mimo_default',
    ttsInstruction: existing?.config.ttsInstruction ?? '',
    voiceProbability:
      existing?.config.voiceProbability === undefined || existing?.config.voiceProbability === null
        ? 0
        : Math.round(existing.config.voiceProbability * 100),
    voiceTool: existing?.config.voiceTool ?? false,
    asrEnabled: existing?.config.asrEnabled ?? true,
    asrLanguage:
      existing?.config.asrLanguage === 'zh' || existing?.config.asrLanguage === 'en'
        ? existing.config.asrLanguage
        : 'auto',
  }

  // 外部插件：按清单声明初始化动态表单
  pluginForm.value = {}
  pluginSecrets.value = {}
  if (preset.kind === 'external') {
    const plugin = pluginOf(preset.type)
    const next: Record<string, unknown> = {}
    for (const field of plugin?.config ?? []) {
      const saved = existing?.config[field.key]
      next[field.key] =
        saved !== undefined && saved !== null
          ? saved
          : (field.default ?? (field.type === 'boolean' ? false : field.type === 'number' ? null : ''))
    }
    pluginForm.value = next
  }

  error.value = null
  notice.value = null
}

function closeForm(): void {
  activePreset.value = null
  editingId.value = null
}

async function save(): Promise<void> {
  const preset = activePreset.value
  if (!preset) return
  error.value = null
  notice.value = null

  const name = form.value.name.trim()
  if (!name) {
    error.value = '给连接器起个名字'
    return
  }
  if (preset.type === 'deepseek_search' && !editingId.value && !form.value.apiKey.trim()) {
    error.value = 'DeepSeek 搜索需要填写 API Key'
    return
  }
  if (preset.type === 'heweather' && !editingId.value && !form.value.apiKey.trim()) {
    error.value = '和风天气需要填写 API Key'
    return
  }
  if (preset.type === 'mimo' && !editingId.value && !form.value.apiKey.trim()) {
    error.value = 'MiMo 语音需要填写 API Key'
    return
  }
  if (preset.type === 'heweather' && !form.value.location.trim() && (form.value.latitude === null || form.value.longitude === null)) {
    error.value = '请填写默认城市，或同时填写经纬度'
    return
  }

  // 外部插件：校验必填项后按清单收集配置与凭据
  if (preset.kind === 'external') {
    const plugin = pluginOf(preset.type)
    if (!plugin) {
      error.value = '这个插件已被卸载，请刷新页面'
      return
    }
    const config: Record<string, unknown> = {}
    for (const field of plugin.config) {
      const value = pluginForm.value[field.key]
      const empty = value === '' || value === null || value === undefined
      if (field.required && empty) {
        error.value = `请填写「${field.label}」`
        return
      }
      config[field.key] = empty ? null : value
    }
    if (plugin.modes.length > 1) config.mode = form.value.mode

    const secret: Record<string, string> = {}
    for (const field of plugin.secrets) {
      const value = pluginSecrets.value[field.key]?.trim()
      if (value) secret[field.key] = value
      else if (field.required && !editingId.value) {
        error.value = `请填写「${field.label}」`
        return
      }
    }

    saving.value = true
    try {
      if (editingId.value) {
        await connectorApi.update(editingId.value, {
          name,
          config,
          ...(Object.keys(secret).length > 0 ? { secret } : {}),
        })
      } else {
        await connectorApi.create({ type: preset.type, name, enabled: true, config, secret })
      }
      await load()
      closeForm()
      notice.value = `${name} 已保存`
    } catch (e) {
      error.value = e instanceof Error ? e.message : '保存失败'
    } finally {
      saving.value = false
    }
    return
  }

  let config: Record<string, unknown>
  if (preset.type === 'deepseek_search') {
    config = {
      mode: form.value.mode,
      baseUrl: form.value.baseUrl.trim() || null,
      count: form.value.count ?? 5,
    }
  } else if (preset.type === 'bilibili') {
    config = { mode: form.value.mode, maxComments: form.value.maxComments ?? 8 }
  } else if (preset.type === 'rsshub') {
    config = { baseUrl: form.value.baseUrl.trim() || null }
  } else if (preset.type === 'mimo') {
    config = {
      mode: form.value.mode,
      baseUrl: form.value.baseUrl.trim() || null,
      ttsVoice: form.value.ttsVoice,
      ttsInstruction: form.value.ttsInstruction.trim() || null,
      voiceProbability: Math.min(1, Math.max(0, (form.value.voiceProbability ?? 0) / 100)),
      voiceTool: form.value.voiceTool,
      asrEnabled: form.value.asrEnabled,
      asrLanguage: form.value.asrLanguage,
    }
  } else {
    config = {
      mode: form.value.mode,
      baseUrl: form.value.baseUrl.trim() || null,
      location: form.value.location.trim() || null,
      latitude: form.value.latitude,
      longitude: form.value.longitude,
      weatherAlways: form.value.weatherAlways,
      weatherOnUserMessage: form.value.weatherOnUserMessage,
      weatherOnMention: form.value.weatherOnMention,
    }
  }

  // 编辑时留空表示保持原凭据不变，避免误清空
  const secret: { apiKey?: string; cookie?: string } = {}
  if (
    (preset.type === 'deepseek_search' || preset.type === 'heweather' || preset.type === 'mimo') &&
    form.value.apiKey.trim()
  ) {
    secret.apiKey = form.value.apiKey.trim()
  }
  if (preset.type === 'bilibili' && form.value.cookie.trim()) {
    secret.cookie = form.value.cookie.trim()
  }

  saving.value = true
  try {
    if (editingId.value) {
      await connectorApi.update(editingId.value, {
        name,
        config,
        ...(Object.keys(secret).length > 0 ? { secret } : {}),
      })
    } else {
      await connectorApi.create({ type: preset.type, name, enabled: true, config, secret })
    }
    await load()
    closeForm()
    notice.value = `${name} 已保存`
  } catch (e) {
    error.value = e instanceof Error ? e.message : '保存失败'
  } finally {
    saving.value = false
  }
}

function replaceConnector(next: Connector): void {
  connectorStore.replace(next)
}

async function toggle(connector: Connector, enabled: boolean): Promise<void> {
  error.value = null
  togglingId.value = connector.id
  try {
    const result = await connectorApi.toggle(connector.id, enabled)
    replaceConnector(result.connector)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '切换状态失败'
  } finally {
    togglingId.value = null
  }
}

async function test(connector: Connector): Promise<void> {
  error.value = null
  notice.value = null
  testingId.value = connector.id
  try {
    const result = await connectorApi.test(connector.id)
    replaceConnector(result.connector)
    if (result.ok) notice.value = result.message
    else error.value = result.message
  } catch (e) {
    error.value = e instanceof Error ? e.message : '测试失败'
  } finally {
    testingId.value = null
  }
}

async function remove(): Promise<void> {
  const target = pendingRemove.value
  if (!target) return
  removing.value = true
  error.value = null
  try {
    await connectorApi.remove(target.id)
    connectorStore.remove(target.id)
    if (editingId.value === target.id) closeForm()
    pendingRemove.value = null
    notice.value = '连接器已删除'
  } catch (e) {
    error.value = e instanceof Error ? e.message : '删除失败'
  } finally {
    removing.value = false
  }
}

function statusLabel(connector: Connector | null): string {
  if (!connector) return '未配置'
  return connector.enabled ? '已启用' : '已停用'
}

function statusClass(connector: Connector | null): string {
  if (!connector) return 'bg-surface-3 text-muted'
  return connector.enabled ? 'bg-success/10 text-success' : 'bg-surface-3 text-muted'
}

function lastTestText(connector: Connector): string {
  if (connector.lastTestAt === null || connector.lastTestAt === undefined) return '还没有测试过'
  const time = new Date(connector.lastTestAt)
  const stamp = `${time.getMonth() + 1}/${time.getDate()} ${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`
  const result = connector.lastTestOk ? '通过' : '失败'
  return `上次测试 ${stamp} · ${result}${connector.lastTestMessage ? `：${connector.lastTestMessage}` : ''}`
}

onMounted(() => {
  void load()
  void loadFeeds()
})
</script>

<template>
  <div class="space-y-3">
    <Alert v-if="error" tone="danger">{{ error }}</Alert>
    <Alert v-else-if="notice" tone="success">{{ notice }}</Alert>

    <SettingsCard
      id="connectors"
      title="连接器"
      description="连接第三方数据源。凭据统一加密保存在服务端，客户端只看到掩码。"
      icon="plug"
    >
      <p v-if="loading" class="py-2 text-[12px] text-muted">读取中…</p>

      <template v-else>
        <div class="relative mb-2.5">
          <span class="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted">
            <Icon name="search" :size="15" />
          </span>
          <input
            v-model="connectorQuery"
            type="text"
            placeholder="搜索连接器：名称、描述或能力标签"
            class="field-shell h-9 w-full rounded-lg pl-8 pr-3 text-[13px] outline-none"
          />
        </div>

        <div v-if="activeFeature" class="mb-2.5 flex items-center gap-2 text-[12px]">
          <span class="rounded-full border border-accent bg-accent px-2 py-0.5 text-accent-text">
            {{ activeFeature }}
          </span>
          <button type="button" class="text-muted hover:text-text" @click="activeFeature = null">
            清除筛选
          </button>
        </div>

        <p
          v-if="filteredPresets.length === 0"
          class="py-4 text-center text-[13px] text-muted"
        >
          没有找到匹配的连接器
        </p>

        <div v-else class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div
            v-for="preset in filteredPresets"
            :key="preset.id"
            class="flex flex-col rounded-lg border border-line bg-surface-2 p-3"
            :class="activePreset?.type === preset.type ? 'sm:col-span-2' : ''"
          >
            <div class="flex items-start gap-2.5">
              <span class="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-surface">
                <SvgIcon :source="preset.icon" :label="preset.label" class="h-5 w-5" />
              </span>
              <div class="min-w-0 flex-1">
                <p class="flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-text-strong">
                  <SvgIcon
                    v-if="preset.textIcon"
                    :source="preset.textIcon"
                    :label="preset.label"
                    auto-width
                    class="h-3.5 max-w-[84px]"
                  />
                  <span v-else>{{ preset.label }}</span>
                  <span
                    class="rounded px-1.5 text-[10px] font-normal"
                    :class="statusClass(connectorOf(preset.type))"
                  >
                    {{ statusLabel(connectorOf(preset.type)) }}
                  </span>
                </p>
                <p class="mt-1 text-[12px] leading-relaxed text-muted">{{ preset.description }}</p>
              </div>
              <Switch
                v-if="connectorOf(preset.type)"
                :model-value="connectorOf(preset.type)!.enabled"
                :disabled="togglingId === connectorOf(preset.type)!.id"
                size="sm"
                :aria-label="`启用 ${preset.label}`"
                @update:model-value="(value) => toggle(connectorOf(preset.type)!, value)"
              />
            </div>

            <div class="mt-2 flex flex-wrap items-center gap-1">
              <button
                v-for="feature in preset.features"
                :key="feature"
                type="button"
                class="rounded-full border px-1.5 py-0.5 text-[11px] leading-4 transition-colors"
                :class="
                  activeFeature === feature
                    ? 'border-accent bg-accent text-accent-text'
                    : 'border-accent/35 bg-accent-soft/60 text-accent hover:border-accent'
                "
                :title="CONNECTOR_FEATURE_HINTS[feature]"
                @click.stop="toggleFeature(feature)"
              >
                {{ feature }}
              </button>
              <span
                v-for="tag in preset.tags"
                :key="tag"
                class="rounded bg-surface-3 px-1.5 py-0.5 text-[11px] leading-4 text-muted"
              >
                {{ tag }}
              </span>
            </div>

            <p
              v-if="preset.kind === 'external' && pluginOf(preset.type)?.status !== 'ready'"
              class="mt-1.5 truncate text-[11px] text-danger"
              :title="pluginOf(preset.type)?.statusMessage ?? ''"
            >
              {{ pluginOf(preset.type)?.statusMessage || '插件未就绪' }}
            </p>
            <p
              v-if="connectorOf(preset.type)"
              class="mt-1.5 truncate text-[11px]"
              :class="connectorOf(preset.type)!.lastTestOk === false ? 'text-danger' : 'text-muted'"
              :title="lastTestText(connectorOf(preset.type)!)"
            >
              {{ lastTestText(connectorOf(preset.type)!) }}
            </p>

            <div class="mt-auto flex flex-wrap items-center gap-1.5 pt-2.5">
              <Button size="sm" variant="secondary" icon="edit" @click="openForm(preset)">
                {{ connectorOf(preset.type) ? '编辑' : '配置' }}
              </Button>
              <Button
                v-if="connectorOf(preset.type)"
                size="sm"
                variant="ghost"
                icon="refresh"
                :loading="testingId === connectorOf(preset.type)!.id"
                @click="test(connectorOf(preset.type)!)"
              >
                测试
              </Button>
              <Button
                v-if="connectorOf(preset.type)"
                size="sm"
                variant="ghost"
                icon="trash"
                :class="preset.kind === 'external' ? '' : 'ml-auto hover:!bg-danger/10 hover:!text-danger'"
                aria-label="删除连接器"
                @click="pendingRemove = connectorOf(preset.type)"
              />
              <Button icon="trash"
                v-if="preset.kind === 'external'"
                size="sm"
                variant="ghost"
                class="ml-auto hover:!bg-danger/10 hover:!text-danger"
                :loading="uninstalling && pendingUninstall?.id === preset.type"
                @click="pendingUninstall = pluginOf(preset.type)"
              >
                卸载插件
              </Button>
            </div>
            <div
              v-if="activePreset?.type === preset.type"
              class="mt-3 space-y-3 border-t border-line pt-3"
            >
              <div class="flex items-center justify-between gap-2">
                <p class="text-[13px] font-medium text-text-strong">
                  {{ editingConnector ? `编辑 ${activePreset.label}` : `配置 ${activePreset.label}` }}
                </p>
                <Button size="sm" variant="ghost" icon="close" @click="closeForm">收起</Button>
              </div>

              <Field label="名称" for-id="connector-name">
                <TextInput id="connector-name" v-model="form.name" :placeholder="activePreset.name" />
              </Field>

              <Field
                v-if="showModeField"
                label="调用方式"
                for-id="connector-mode"
                :hint="MODE_HINTS[String(activePreset.type)]"
              >
                <Select id="connector-mode" v-model="form.mode" :options="MODE_OPTIONS" />
              </Field>

              <template v-if="activePreset.type === 'deepseek_search'">
                <Field
                  label="API Key"
                  for-id="connector-key"
                  :hint="
                    editingConnector?.secretMasked.apiKey
                      ? `已保存：${editingConnector.secretMasked.apiKey}，留空表示不修改`
                      : '服务端加密保存，接口只回显掩码'
                  "
                >
                  <TextInput
                    id="connector-key"
                    v-model="form.apiKey"
                    type="password"
                    placeholder="sk-..."
                    autocomplete="off"
                    spellcheck="false"
                  />
                </Field>
                <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Base URL" for-id="connector-base" optional hint="留空使用 api.deepseek.com">
                    <TextInput
                      id="connector-base"
                      v-model="form.baseUrl"
                      placeholder="https://api.deepseek.com"
                      spellcheck="false"
                    />
                  </Field>
                  <Field label="结果条数" for-id="connector-count" hint="1-20 条，默认 5">
                    <NumberInput
                      id="connector-count"
                      v-model="form.count"
                      :min="1"
                      :max="20"
                      suffix="条"
                    />
                  </Field>
                </div>
              </template>

              <template v-if="activePreset && String(activePreset.type) === 'heweather'">
                <Field label="和风天气 API Key" for-id="connector-key" :hint="editingConnector?.secretMasked.apiKey ? `已保存：${editingConnector.secretMasked.apiKey}，留空表示不修改` : '服务端加密保存，只返回掩码'">
                  <TextInput id="connector-key" v-model="form.apiKey" type="password" placeholder="请输入 API Key" autocomplete="off" />
                </Field>
                <Field label="API 地址" for-id="connector-base" optional hint="留空使用 QWeather 官方 API；也可填自建代理的 /v7 基础地址">
                  <TextInput id="connector-base" v-model="form.baseUrl" placeholder="https://api.qweather.com/v7" spellcheck="false" />
                </Field>
                <Field label="默认城市" for-id="connector-location" optional hint="城市名或和风天气 Location ID；填写经纬度时优先使用经纬度">
                  <TextInput id="connector-location" v-model="form.location" placeholder="北京 或 101010100" />
                </Field>
                <div class="grid grid-cols-2 gap-3">
                  <Field label="纬度" for-id="connector-latitude" optional><NumberInput id="connector-latitude" v-model="form.latitude" :integer="false" :min="-90" :max="90" /></Field>
                  <Field label="经度" for-id="connector-longitude" optional><NumberInput id="connector-longitude" v-model="form.longitude" :integer="false" :min="-180" :max="180" /></Field>
                </div>
                <div v-if="form.mode === 'keyword'" class="space-y-2">
                  <label v-for="setting in [
                    { key: 'weatherAlways', label: '每次对话都注入天气' },
                    { key: 'weatherOnUserMessage', label: 'AI 主动消息时注入天气' },
                    { key: 'weatherOnMention', label: '用户提到天气时注入' },
                  ]" :key="setting.key" class="flex items-center justify-between gap-3 text-[12px] text-text">
                    {{ setting.label }}
                    <Switch v-model="form[setting.key]" size="sm" />
                  </label>
                </div>
              </template>
              <template v-else-if="activePreset && String(activePreset.type) === 'mimo'">
                <Field
                  label="MiMo API Key"
                  for-id="connector-key"
                  :hint="
                    editingConnector?.secretMasked.apiKey
                      ? `已保存：${editingConnector.secretMasked.apiKey}，留空表示不修改`
                      : '在 MiMo 开放平台获取，服务端加密保存，只返回掩码'
                  "
                >
                  <TextInput
                    id="connector-key"
                    v-model="form.apiKey"
                    type="password"
                    placeholder="请输入 API Key"
                    autocomplete="off"
                    spellcheck="false"
                  />
                </Field>
                <Field label="API 地址" for-id="connector-base" optional hint="留空使用 api.xiaomimimo.com/v1；也可填自建代理地址">
                  <TextInput
                    id="connector-base"
                    v-model="form.baseUrl"
                    placeholder="https://api.xiaomimimo.com/v1"
                    spellcheck="false"
                  />
                </Field>
                <Field label="音色" for-id="connector-voice">
                  <Select id="connector-voice" v-model="form.ttsVoice" :options="MIMO_VOICES" />
                </Field>
                <Field
                  label="风格指令"
                  for-id="connector-instruction"
                  optional
                  hint="自然语言描述语气与风格，如「温柔但带一点沙哑，语速偏慢」，每次合成都生效"
                >
                  <Textarea
                    id="connector-instruction"
                    v-model="form.ttsInstruction"
                    :rows="3"
                    placeholder="例：用轻快活泼的语气说话，语速稍快，像朋友聊天"
                  />
                </Field>
                <template v-if="form.mode === 'keyword'">
                  <Field label="自动发语音概率" for-id="connector-probability" hint="AI 每条回复按此概率转成语音，0 表示不启用">
                    <NumberInput
                      id="connector-probability"
                      v-model="form.voiceProbability"
                      :min="0"
                      :max="100"
                      suffix="%"
                    />
                  </Field>
                  <label class="flex items-center justify-between gap-3 text-[12px] text-text">
                    允许 AI 主动发语音（模型觉得合适时在回复里带 [[voice]] 标记）
                    <Switch v-model="form.voiceTool" size="sm" />
                  </label>
                </template>

                <div class="space-y-2 border-t border-line pt-3">
                  <label class="flex items-center justify-between gap-3 text-[12px] text-text">
                    语音转文字（输入框麦克风与语音消息转写）
                    <Switch v-model="form.asrEnabled" size="sm" />
                  </label>
                  <Field
                    v-if="form.asrEnabled"
                    label="识别语种"
                    for-id="connector-asr-language"
                    hint="明确语种识别更准，中英混说交给自动识别"
                  >
                    <Select
                      id="connector-asr-language"
                      v-model="form.asrLanguage"
                      :options="ASR_LANGUAGES"
                    />
                  </Field>
                  <p class="text-[12px] leading-relaxed text-muted">
                    {{
                      form.asrEnabled
                        ? '开启后输入框会出现麦克风：点一下开始说话，再点结束，识别结果直接写进输入框。'
                        : '关闭后不显示语音按钮，语音消息也不会转写。'
                    }}
                  </p>
                </div>
              </template>
              <template v-else-if="activePreset && String(activePreset.type) === 'rsshub'">
                <Field
                  label="RSSHub 实例"
                  for-id="connector-base"
                  optional
                  hint="留空使用 rsshub.app；国内访问不畅时换成自建或镜像地址。配好之后订阅源可以只写路由，如 /zhihu/hotlist"
                >
                  <TextInput
                    id="connector-base"
                    v-model="form.baseUrl"
                    placeholder="https://rsshub.app"
                    spellcheck="false"
                  />
                </Field>
                <p class="text-[12px] leading-relaxed text-muted">
                  保存后到下方「订阅源」里添加具体地址。抓到的内容不会出现在聊天里，只会作为 AI
                  主动开口时的话题素材，由它用自己的话讲出来。
                </p>
                <!-- 订阅源：内容只在后台当话题，界面里不展示任何条目正文 -->
                <div
                  v-if="rssConnector"
                  class="mt-3 space-y-2 rounded-lg border border-line bg-surface-2 p-3"
                >
                  <div class="flex items-center justify-between gap-2">
                    <div class="min-w-0">
                      <p class="text-[13px] font-medium text-text-strong">
                        订阅源 <span class="text-muted">· {{ rssFeeds.length }} 个</span>
                      </p>
                      <p class="mt-0.5 text-[11px] leading-relaxed text-muted">
                        抓取结果只进话题池，AI 会挑自己聊得来的讲给你听，不会把标题和链接丢过来
                      </p>
                    </div>
                    <Button size="sm" variant="secondary" icon="plus" @click="openFeedForm()">添加</Button>
                  </div>

                  <p v-if="rssFeeds.length === 0" class="py-1.5 text-[12px] text-muted">
                    还没有订阅源。加一个之后，角色主动找你时就有话可聊了。
                  </p>

                  <div v-if="feedFormOpen && !feedEditingId" class="space-y-3 rounded-lg border border-line bg-surface p-3">
                    <p class="text-[13px] font-medium text-text-strong">
                      {{ feedEditingId ? '编辑订阅源' : '添加订阅源' }}
                    </p>
                    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Field label="名称" for-id="feed-name">
                        <TextInput id="feed-name" v-model="feedForm.name" placeholder="科技新闻" />
                      </Field>
                      <Field label="绑定角色" for-id="feed-persona" hint="这条源的内容只给这个角色当话题">
                        <Select id="feed-persona" v-model="feedForm.personaId" :options="personaOptions" />
                      </Field>
                    </div>
                    <Field
                      label="订阅地址"
                      for-id="feed-url"
                      hint="完整 RSS/Atom 地址，或 / 开头的 RSSHub 路由（如 /zhihu/hotlist）"
                    >
                      <TextInput
                        id="feed-url"
                        v-model="feedForm.url"
                        placeholder="https://example.com/feed.xml"
                        spellcheck="false"
                      />
                    </Field>
                    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Field label="拉取间隔" for-id="feed-interval" hint="最小 5 分钟">
                        <NumberInput
                          id="feed-interval"
                          v-model="feedForm.intervalMinutes"
                          :min="5"
                          :max="1440"
                          suffix="分钟"
                        />
                      </Field>
                      <Field
                        label="关键词过滤"
                        for-id="feed-keywords"
                        optional
                        hint="逗号分隔，标题或摘要命中任一才收；留空全收"
                      >
                        <TextInput
                          id="feed-keywords"
                          v-model="feedForm.keywords"
                          placeholder="AI, 开源, 新番"
                          spellcheck="false"
                        />
                      </Field>
                    </div>
                    <div class="flex items-center justify-end gap-2 border-t border-line pt-2.5">
                      <Button icon="close" size="sm" variant="ghost" @click="feedFormOpen = false">取消</Button>
                      <Button icon="check" size="sm" variant="primary" :loading="feedSaving" @click="saveFeed">
                        保存订阅源
                      </Button>
                    </div>
                  </div>

                  <div
                    v-for="feed in rssFeeds"
                    :key="feed.id"
                    class="rounded-lg border border-line bg-surface p-2.5"
                  >
                    <div class="flex items-start gap-2">
                      <div class="min-w-0 flex-1">
                        <p class="flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-text-strong">
                          <span class="truncate">{{ feed.name }}</span>
                          <span class="rounded bg-surface-3 px-1.5 text-[10px] font-normal text-muted">
                            {{ personaNameOf(feed) }}
                          </span>
                          <span
                            v-if="feed.pendingCount > 0"
                            class="rounded bg-success/10 px-1.5 text-[10px] font-normal text-success"
                          >
                            {{ feed.pendingCount }} 条可聊
                          </span>
                        </p>
                        <p class="mt-1 truncate text-[11px] text-muted" :title="feed.url">{{ feed.url }}</p>
                        <p
                          class="mt-0.5 truncate text-[11px]"
                          :class="feed.lastPollOk === false ? 'text-danger' : 'text-muted'"
                          :title="feedPollText(feed)"
                        >
                          {{ feedPollText(feed) }}
                        </p>
                      </div>
                      <Switch
                        :model-value="feed.enabled"
                        size="sm"
                        :aria-label="`启用 ${feed.name}`"
                        @update:model-value="(value) => toggleFeed(feed, value)"
                      />
                    </div>

                    <div class="mt-2 flex flex-wrap items-center gap-1.5">
                      <Button size="sm" variant="ghost" icon="refresh" :loading="feedPollingId === feed.id" @click="pollFeed(feed)">
                        立即拉取
                      </Button>
                      <Button size="sm" variant="ghost" icon="edit" @click="openFeedForm(feed)">编辑</Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon="trash"
                        class="ml-auto hover:!bg-danger/10 hover:!text-danger"
                        aria-label="删除订阅源"
                        @click="pendingFeedRemove = feed"
                      />
                    </div>
                    <div v-if="feedFormOpen && feedEditingId === feed.id" class="space-y-3 rounded-lg border border-line bg-surface p-3">
                      <p class="text-[13px] font-medium text-text-strong">
                        {{ feedEditingId ? '编辑订阅源' : '添加订阅源' }}
                      </p>
                      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <Field label="名称" for-id="feed-name">
                          <TextInput id="feed-name" v-model="feedForm.name" placeholder="科技新闻" />
                        </Field>
                        <Field label="绑定角色" for-id="feed-persona" hint="这条源的内容只给这个角色当话题">
                          <Select id="feed-persona" v-model="feedForm.personaId" :options="personaOptions" />
                        </Field>
                      </div>
                      <Field
                        label="订阅地址"
                        for-id="feed-url"
                        hint="完整 RSS/Atom 地址，或 / 开头的 RSSHub 路由（如 /zhihu/hotlist）"
                      >
                        <TextInput
                          id="feed-url"
                          v-model="feedForm.url"
                          placeholder="https://example.com/feed.xml"
                          spellcheck="false"
                        />
                      </Field>
                      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <Field label="拉取间隔" for-id="feed-interval" hint="最小 5 分钟">
                          <NumberInput
                            id="feed-interval"
                            v-model="feedForm.intervalMinutes"
                            :min="5"
                            :max="1440"
                            suffix="分钟"
                          />
                        </Field>
                        <Field
                          label="关键词过滤"
                          for-id="feed-keywords"
                          optional
                          hint="逗号分隔，标题或摘要命中任一才收；留空全收"
                        >
                          <TextInput
                            id="feed-keywords"
                            v-model="feedForm.keywords"
                            placeholder="AI, 开源, 新番"
                            spellcheck="false"
                          />
                        </Field>
                      </div>
                      <div class="flex items-center justify-end gap-2 border-t border-line pt-2.5">
                        <Button icon="close" size="sm" variant="ghost" @click="feedFormOpen = false">取消</Button>
                        <Button icon="check" size="sm" variant="primary" :loading="feedSaving" @click="saveFeed">
                          保存订阅源
                        </Button>
                      </div>
                    </div>
                  </div>

                </div>
              </template>
              <template v-else-if="activePlugin">
                <Alert v-if="activePlugin.status !== 'ready'" tone="danger">
                  {{ activePlugin.statusMessage || '插件当前不可用' }}
                </Alert>
                <p class="text-[12px] leading-relaxed text-muted">
                  由外部插件「{{ activePlugin.name }}」v{{ activePlugin.version }} 提供。
                  工具：{{ activePlugin.tools.length > 0 ? activePlugin.tools.map((tool) => tool.name).join('、') : '无' }}；
                  网络权限：{{ activePlugin.permissions.network.length > 0 ? activePlugin.permissions.network.join('、') : '不访问外网' }}
                </p>
                <Field
                  v-for="field in activePlugin.config"
                  :key="field.key"
                  :label="field.label"
                  :for-id="`plugin-${field.key}`"
                  :optional="!field.required"
                  :hint="field.hint"
                >
                  <Switch
                    v-if="field.type === 'boolean'"
                    v-model="pluginForm[field.key]"
                    size="sm"
                  />
                  <Select
                    v-else-if="field.type === 'enum'"
                    :id="`plugin-${field.key}`"
                    v-model="pluginForm[field.key]"
                    :options="field.options ?? []"
                  />
                  <NumberInput
                    v-else-if="field.type === 'number'"
                    :id="`plugin-${field.key}`"
                    v-model="pluginForm[field.key]"
                    :min="field.min"
                    :max="field.max"
                    :integer="false"
                  />
                  <Textarea
                    v-else-if="field.type === 'text'"
                    :id="`plugin-${field.key}`"
                    v-model="pluginForm[field.key]"
                    :rows="3"
                    :placeholder="field.placeholder"
                  />
                  <TextInput
                    v-else
                    :id="`plugin-${field.key}`"
                    v-model="pluginForm[field.key]"
                    :placeholder="field.placeholder"
                    spellcheck="false"
                  />
                </Field>
                <Field
                  v-for="field in activePlugin.secrets"
                  :key="field.key"
                  :label="field.label"
                  :for-id="`plugin-secret-${field.key}`"
                  :optional="!field.required"
                  :hint="
                    editingConnector?.secretMasked[field.key]
                      ? `已保存：${editingConnector.secretMasked[field.key]}，留空表示不修改`
                      : (field.hint ?? '服务端加密保存，接口只回显掩码')
                  "
                >
                  <TextInput
                    :id="`plugin-secret-${field.key}`"
                    v-model="pluginSecrets[field.key]"
                    type="password"
                    autocomplete="off"
                    spellcheck="false"
                  />
                </Field>
              </template>
              <template v-else>
                <Field
                  label="B 站 Cookie"
                  for-id="connector-cookie"
                  optional
                  :hint="
                    editingConnector?.secretMasked.cookie
                      ? `已保存：${editingConnector.secretMasked.cookie}，留空表示不修改`
                      : '登录 B 站后从浏览器开发者工具复制 Cookie；填了才能抓取字幕，否则只能读公开信息与热评'
                  "
                >
                  <Textarea
                    id="connector-cookie"
                    v-model="form.cookie"
                    :rows="3"
                    mono
                    placeholder="SESSDATA=...; bili_jct=...;"
                    spellcheck="false"
                  />
                </Field>
                <Field label="热评条数" for-id="connector-comments" hint="无字幕降级时取多少条热评，0 表示不取">
                  <NumberInput
                    id="connector-comments"
                    v-model="form.maxComments"
                    :min="0"
                    :max="20"
                    suffix="条"
                  />
                </Field>
              </template>

              <div class="flex items-center justify-end gap-2 border-t border-line pt-3">
                <Button icon="close" size="sm" variant="ghost" @click="closeForm">取消</Button>
                <Button icon="check" size="sm" variant="primary" :loading="saving" @click="save">保存连接器</Button>
              </div>
            </div>
          </div>
        </div>
      </template>

      <div v-if="importEnabled" class="mt-3 rounded-lg border border-dashed border-line bg-surface-2 p-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="min-w-0">
            <p class="text-[13px] font-medium text-text-strong">外部连接器</p>
            <p class="mt-0.5 text-[11px] leading-relaxed text-muted">
              导入插件包（含 connector.json 与入口模块）。插件在服务端沙箱子进程里运行，不能读写服务器文件。
            </p>
          </div>
          <Button
            size="sm"
            variant="secondary"
            icon="plus"
            :loading="importing"
            @click="importInput?.click()"
          >
            导入 .zip
          </Button>
        </div>
        <input
          ref="importInput"
          type="file"
          accept=".zip,application/zip"
          class="hidden"
          @change="onImportFile"
        />
      </div>

    </SettingsCard>

    <ConfirmDialog
      :open="Boolean(pendingFeedRemove)"
      title="删除这个订阅源？"
      description="已抓取但没用掉的素材会一起清掉，已经聊过的内容不受影响。"
      confirm-text="删除订阅源"
      :loading="feedRemoving"
      @update:open="(value) => !value && (pendingFeedRemove = null)"
      @confirm="removeFeed"
    />

    <ConfirmDialog
      :open="Boolean(pendingUninstall)"
      title="卸载这个连接器插件？"
      :description="`「${pendingUninstall?.name ?? ''}」的插件文件会被删除，基于它的连接器实例将不可用；已保存的凭据需要重新配置。`"
      confirm-text="卸载插件"
      :loading="uninstalling"
      @update:open="(value) => !value && (pendingUninstall = null)"
      @confirm="uninstallPlugin"
    />

    <ConfirmDialog
      :open="Boolean(pendingRemove)"
      title="删除这个连接器？"
      :description="`「${pendingRemove?.name ?? ''}」的加密凭据会被一并清除，已缓存的视频总结保留。`"
      confirm-text="删除连接器"
      :loading="removing"
      @update:open="(value) => !value && (pendingRemove = null)"
      @confirm="remove"
    />
  </div>
</template>
