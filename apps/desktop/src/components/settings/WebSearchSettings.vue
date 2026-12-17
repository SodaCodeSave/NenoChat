<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, onMounted, ref } from 'vue'
import { useSlidingIndicator } from '@/composables/sliding-indicator'
import {
  DEFAULT_SEARCH_KEYWORDS,
  describeTriggerKeywords,
  type WebSearchProvider,
} from '@nenochat/shared'
import SvgIcon from '@/components/ui/SvgIcon.vue'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import Field from '@/components/ui/form/Field.vue'
import TextInput from '@/components/ui/form/TextInput.vue'
import Textarea from '@/components/ui/form/Textarea.vue'
import NumberInput from '@/components/ui/form/NumberInput.vue'
import Select from '@/components/ui/form/Select.vue'
import Button from '@/components/ui/form/Button.vue'
import Switch from '@/components/ui/form/Switch.vue'
import Alert from '@/components/ui/form/Alert.vue'
import { webSearchApi } from '@/api/web-search'
import { WEB_SEARCH_PROVIDER_CARDS, webSearchProviderCardOf } from '@/config/web-search'

const loading = ref(true)
const saving = ref(false)
const testing = ref(false)
const error = ref<unknown>(null)
const notice = ref<string | null>(null)

const selectedProvider = ref<WebSearchProvider>('deepseek')
const hasSaved = ref(false)
const savedMaskedKey = ref<string | null>(null)
const savedAt = ref<string | null>(null)

const form = ref({
  enabled: true,
  mode: 'tool' as 'tool' | 'keyword',
  baseUrl: '',
  count: 5 as number | null,
  keywords: [...DEFAULT_SEARCH_KEYWORDS] as string[],
  keywordAlways: false,
  apiKey: '',
})
const keywordText = ref(DEFAULT_SEARCH_KEYWORDS.join('\n'))

const MODE_OPTIONS = [
  { value: 'tool', label: '工具模式（AI 按需调用）' },
  { value: 'keyword', label: '关键词模式（自动触发）' },
]

const activeCard = computed(() => webSearchProviderCardOf(selectedProvider.value))

/** 服务商卡片选中高亮：整块跟着选中的卡片滑动 */
const pickerEl = ref<HTMLElement | null>(null)
const { state: pickerState, style: pickerStyle } = useSlidingIndicator(
  pickerEl,
  '[data-active="true"]',
  () => selectedProvider.value,
)
const keywordSummary = computed(() =>
  describeTriggerKeywords(parseKeywords(keywordText.value), form.value.keywordAlways),
)

function parseKeywords(raw: string): string[] {
  return [...new Set(raw.split(/[\n,，、]+/).map((item) => item.trim()).filter(Boolean))].slice(0, 30)
}

function restoreKeywords(): void {
  form.value.keywords = [...DEFAULT_SEARCH_KEYWORDS]
  keywordText.value = form.value.keywords.join('\n')
  notice.value = '已填入内置触发词，可继续修改'
  error.value = null
}

function formatTime(value: number | null | undefined): string | null {
  if (!value) return null
  const time = new Date(value)
  return `${time.getMonth() + 1}/${time.getDate()} ${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`
}

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const { setting } = await webSearchApi.get()
    if (!setting) {
      hasSaved.value = false
      savedMaskedKey.value = null
      savedAt.value = null
      return
    }
    hasSaved.value = true
    selectedProvider.value = setting.provider
    savedMaskedKey.value = setting.secretMasked.apiKey ?? null
    savedAt.value = formatTime(setting.lastTestAt)
    form.value = {
      enabled: setting.enabled,
      mode: setting.config.mode,
      baseUrl: setting.config.baseUrl ?? '',
      count: setting.config.count,
      keywords: [...setting.config.keywords],
      keywordAlways: setting.config.keywordAlways,
      apiKey: '',
    }
    keywordText.value = setting.config.keywords.join('\n')
  } catch (e) {
    error.value = e
  } finally {
    loading.value = false
  }
}

/** 切换服务商只改选择，端点与凭据等保存时由服务端按新服务商重置 */
function selectProvider(provider: WebSearchProvider): void {
  if (selectedProvider.value === provider) return
  selectedProvider.value = provider
  form.value.baseUrl = ''
  form.value.apiKey = ''
  savedMaskedKey.value = null
  error.value = null
  notice.value = `已切换到 ${webSearchProviderCardOf(provider).label}，保存后生效`
}

async function save(): Promise<void> {
  error.value = null
  notice.value = null
  const apiKey = form.value.apiKey.trim()
  if (activeCard.value.requiresApiKey && !apiKey && !savedMaskedKey.value) {
    error.value = `${activeCard.value.label} 需要填写 API Key`
    return
  }
  saving.value = true
  try {
    const { setting } = await webSearchApi.save({
      provider: selectedProvider.value,
      enabled: form.value.enabled,
      baseUrl: form.value.baseUrl.trim() || null,
      count: form.value.count ?? 5,
      mode: form.value.mode,
      keywords: parseKeywords(keywordText.value),
      keywordAlways: form.value.keywordAlways,
      ...(apiKey ? { apiKey } : {}),
    })
    hasSaved.value = true
    savedMaskedKey.value = setting.secretMasked.apiKey ?? null
    savedAt.value = formatTime(setting.lastTestAt)
    form.value.apiKey = ''
    notice.value = '网络搜索设置已保存，下次对话立即生效'
  } catch (e) {
    error.value = e
  } finally {
    saving.value = false
  }
}

async function toggle(enabled: boolean): Promise<void> {
  error.value = null
  if (!hasSaved.value) {
    notice.value = '先保存配置，再启用网络搜索'
    return
  }
  try {
    const { setting } = await webSearchApi.toggle(enabled)
    form.value.enabled = setting.enabled
    notice.value = setting.enabled ? '网络搜索已启用' : '网络搜索已停用'
  } catch (e) {
    error.value = e
  }
}

async function test(): Promise<void> {
  error.value = null
  notice.value = null
  testing.value = true
  try {
    if (form.value.apiKey.trim() || form.value.baseUrl.trim() || form.value.mode !== 'tool') {
      await save()
    }
    const result = await webSearchApi.test()
    savedAt.value = formatTime(Date.now())
    if (result.ok) notice.value = result.message
    else error.value = result.message
  } catch (e) {
    error.value = e instanceof Error ? e : '测试失败'
  } finally {
    testing.value = false
  }
}

onMounted(() => {
  void load()
})
</script>

<template>
  <div class="space-y-3">
    <Alert v-if="error" tone="danger"><ErrorText :error="error" /></Alert>
    <Alert v-else-if="notice" tone="success">{{ notice }}</Alert>

    <SettingsCard
      id="web-search"
      title="网络搜索"
      description="让 AI 能检索最新网页资料。选择一家服务商并填好凭据；密钥加密保存在服务端，客户端只看到掩码。"
      icon="compass"
    >
      <p v-if="loading" class="py-2 text-[12px] text-muted">读取中…</p>

      <template v-else>
        <div class="mb-3 flex items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 px-3 py-2.5">
          <div class="min-w-0">
            <p class="text-[13px] font-medium text-text-strong">启用网络搜索</p>
            <p class="mt-0.5 text-[11px] leading-relaxed text-muted">
              停用后 AI 不会联网，也不会读取你发的链接正文
            </p>
          </div>
          <Switch
            :model-value="form.enabled"
            :disabled="!hasSaved"
            size="sm"
            aria-label="启用网络搜索"
            @update:model-value="toggle"
          />
        </div>

        <p class="mb-2 text-[12px] font-medium text-text-strong">选择服务商</p>
        <div ref="pickerEl" class="relative mb-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <span
            v-if="pickerState.visible"
            class="pick-indicator"
            :class="{ 'pick-indicator--static': !pickerState.ready }"
            :style="pickerStyle"
            aria-hidden="true"
          />
          <button
            v-for="(card, index) in WEB_SEARCH_PROVIDER_CARDS"
            :key="card.id"
            type="button"
            class="stagger-rise relative z-10 flex flex-col items-start gap-2 rounded-lg border p-3 text-left transition-colors"
            :style="{ '--i': index }"
            :data-active="selectedProvider === card.id ? 'true' : 'false'"
            :class="
              selectedProvider === card.id
                ? 'border-transparent bg-transparent'
                : 'border-line bg-surface-2 hover:border-accent/50'
            "
            @click="selectProvider(card.id)"
          >
            <span class="flex items-center gap-2">
              <span class="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-surface">
                <SvgIcon :source="card.icon" :label="card.label" class="h-4 w-4" />
              </span>
              <SvgIcon :source="card.textIcon" :label="card.label" auto-width class="h-3.5 max-w-[72px]" />
            </span>
            <span class="text-[11px] leading-relaxed text-muted">{{ card.description }}</span>
          </button>
        </div>

        <div class="animate-rise-in space-y-3 rounded-lg border border-line bg-surface-2 p-3">
          <div class="flex items-center justify-between gap-2">
            <p class="text-[13px] font-medium text-text-strong">
              {{ activeCard.label }} 配置
            </p>
            <span
              v-if="hasSaved && selectedProvider === activeCard.id"
              class="rounded bg-success/10 px-1.5 py-0.5 text-[10px] text-success"
            >
              已配置
            </span>
          </div>

          <Field
            v-if="activeCard.requiresApiKey"
            label="API Key"
            for-id="web-search-key"
            :hint="
              savedMaskedKey && selectedProvider === activeCard.id
                ? `已保存：${savedMaskedKey}，留空表示不修改`
                : activeCard.apiKeyHint
            "
          >
            <TextInput
              id="web-search-key"
              v-model="form.apiKey"
              type="password"
              placeholder="留空表示沿用已保存的密钥"
              autocomplete="off"
              spellcheck="false"
            />
          </Field>
          <p v-else class="text-[11px] leading-relaxed text-muted">
            {{ activeCard.apiKeyHint }}
          </p>

          <Field label="接口地址" for-id="web-search-base" optional :hint="activeCard.baseUrlHint">
            <TextInput
              id="web-search-base"
              v-model="form.baseUrl"
              :placeholder="activeCard.baseUrlPlaceholder"
              spellcheck="false"
            />
          </Field>

          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="调用方式" for-id="web-search-mode" hint="工具模式由 AI 自己决定；关键词模式按下面的触发词自动联网">
              <Select id="web-search-mode" v-model="form.mode" :options="MODE_OPTIONS" />
            </Field>
            <Field label="结果条数" for-id="web-search-count" hint="1-20 条，默认 5">
              <NumberInput id="web-search-count" v-model="form.count" :min="1" :max="20" suffix="条" />
            </Field>
          </div>

          <div v-if="form.mode === 'keyword'" class="space-y-3 rounded-lg border border-line bg-surface p-3">
            <div class="flex items-center justify-between gap-2">
              <p class="text-[12px] font-medium text-text-strong">关键词触发</p>
              <Button size="sm" variant="ghost" icon="refresh" @click="restoreKeywords">恢复内置词</Button>
            </div>
            <p class="text-[11px] leading-relaxed text-muted">
              {{ keywordSummary }}。一行一个词，也可用逗号分隔；留空就是每次对话都联网，会增加 token 与接口调用消耗。
            </p>
            <Field for-id="web-search-keywords" label="触发词" optional hint="包含其中一个词即触发，无需完全匹配">
              <Textarea
                id="web-search-keywords"
                v-model="keywordText"
                :rows="3"
                placeholder="搜索&#10;查一下&#10;最新"
              />
            </Field>
            <label class="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 px-3 py-2.5">
              <span class="text-[12px] text-text">关键词非空时也每次都联网</span>
              <Switch v-model="form.keywordAlways" size="sm" aria-label="每次都联网" />
            </label>
          </div>

          <div class="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
            <Button size="sm" variant="ghost" icon="refresh" :loading="testing" @click="test">测试连接</Button>
            <Button size="sm" variant="primary" icon="check" :loading="saving" @click="save">保存设置</Button>
          </div>
        </div>

        <p class="mt-3 text-[11px] leading-relaxed text-muted">
          保存后到「连接器」里不再需要配置搜索；网页正文抓取走服务端通用方式，与所选服务商无关。
          <span v-if="savedAt">上次测试 {{ savedAt }}。</span>
        </p>
      </template>
    </SettingsCard>
  </div>
</template>
