<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, onMounted, ref } from 'vue'
import {
  DEFAULT_IMAGE_KEYWORDS,
  IMAGE_PRESETS,
  IMAGE_QUALITIES,
  describeTriggerKeywords,
  findImagePreset,
  type ImageGenerationSettings as ImageSettings,
  type ImagePreset,
} from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import Field from '@/components/ui/form/Field.vue'
import TextInput from '@/components/ui/form/TextInput.vue'
import Textarea from '@/components/ui/form/Textarea.vue'
import Select from '@/components/ui/form/Select.vue'
import Button from '@/components/ui/form/Button.vue'
import Switch from '@/components/ui/form/Switch.vue'
import Alert from '@/components/ui/form/Alert.vue'
import { imageGenerationApi } from '@/api/image-generation'
import { imagePresetIcon, imageProviderIcon } from '@/config/image-generation'
import { useImageReveal } from '@/composables/image-reveal'

const reveal = useImageReveal()

const loading = ref(true)
const saving = ref(false)
const testing = ref(false)
const error = ref<unknown>(null)
const notice = ref<string | null>(null)

const providers = ref<Array<{ id: string; name: string }>>([])
const savedMaskedKey = ref<string | null>(null)
const form = ref({
  enabled: false,
  mode: 'provider' as 'provider' | 'custom',
  triggerMode: 'tool' as 'tool' | 'keyword',
  preset: 'openai' as ImagePreset,
  providerId: '',
  baseUrl: '',
  apiKey: '',
  model: 'gpt-image-2.6-sunburst',
  size: '1024x1024',
  quality: 'medium' as (typeof IMAGE_QUALITIES)[number],
  appearanceEnabled: false,
  appearanceDefault: 'exclude' as 'include' | 'exclude',
  keywords: [...DEFAULT_IMAGE_KEYWORDS] as string[],
  keywordAlways: false,
  revealAnimation: false,
})
const keywordText = ref(DEFAULT_IMAGE_KEYWORDS.join('\n'))
const testResult = ref<{ ok: boolean; at: number | null; message: string | null }>({
  ok: false,
  at: null,
  message: null,
})

const MODE_OPTIONS = [
  { value: 'provider', label: '使用现有 AI 服务商' },
  { value: 'custom', label: '自定义 API 地址与密钥' },
]
const TRIGGER_MODE_OPTIONS = [
  { value: 'tool', label: '工具调用（推荐）' },
  { value: 'keyword', label: '伪工具标记（兼容不支持工具调用的模型）' },
]
const PRESET_OPTIONS = IMAGE_PRESETS.map((preset) => ({
  value: preset.id,
  label: preset.label,
  icon: imagePresetIcon(preset.id),
}))
const PROVIDER_OPTIONS = computed(() =>
  providers.value.map((item) => ({ value: item.id, label: item.name, icon: imageProviderIcon(item.name) })),
)
const QUALITY_OPTIONS = IMAGE_QUALITIES.map((value) => ({
  value,
  label: value === 'low' ? '低（更快更省）' : value === 'high' ? '高（更精细）' : '标准',
}))
const APPEARANCE_DEFAULT_OPTIONS = [
  { value: 'exclude', label: '不携带（推荐）' },
  { value: 'include', label: '携带角色外貌' },
]
const currentPreset = computed(() => findImagePreset(form.value.preset))
const canUseProvider = computed(() => providers.value.length > 0)
const keywordSummary = computed(() =>
  describeTriggerKeywords(form.value.keywords, form.value.keywordAlways),
)

function applySettings(settings: ImageSettings): void {
  form.value = {
    enabled: settings.enabled,
    mode: settings.mode,
    triggerMode: settings.triggerMode,
    preset: settings.preset,
    providerId: settings.providerId ?? '',
    baseUrl: settings.baseUrl,
    apiKey: '',
    model: settings.model,
    size: settings.size,
    quality: settings.quality,
    appearanceEnabled: settings.appearanceEnabled,
    appearanceDefault: settings.appearanceDefault,
    keywords: [...settings.keywords],
    keywordAlways: settings.keywordAlways,
    revealAnimation: settings.revealAnimation,
  }
  keywordText.value = settings.keywords.join('\n')
  savedMaskedKey.value = settings.apiKeyMasked
  testResult.value = {
    ok: settings.lastTestOk === true,
    at: settings.lastTestAt,
    message: settings.lastTestMessage,
  }
  reveal.apply(settings.revealAnimation)
}

/** 输入框一行一个词，也兼容逗号与顿号分隔 */
function parseKeywords(raw: string): string[] {
  return [...new Set(raw.split(/[\n,，、]+/).map((item) => item.trim()).filter(Boolean))].slice(0, 30)
}

function restoreDefaultKeywords(): void {
  form.value.keywords = [...DEFAULT_IMAGE_KEYWORDS]
  keywordText.value = DEFAULT_IMAGE_KEYWORDS.join('\n')
  notice.value = '已填入内置触发词，可继续修改'
  error.value = null
}

function onPresetChange(value: string | number | null): void {
  const preset = findImagePreset(typeof value === 'string' ? value : '')
  form.value.preset = preset.id
  form.value.baseUrl = preset.baseUrl
  form.value.model = preset.model
  form.value.size = preset.sizes[0]
  notice.value = `已填入「${preset.label}」的默认值，按实际部署修改`
  error.value = null
}

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const data = await imageGenerationApi.load()
    providers.value = data.providers
    applySettings(data.settings)
    if (!canUseProvider.value && form.value.mode === 'provider') form.value.mode = 'custom'
  } catch (e) {
    error.value = e instanceof Error ? e : '读取图像生成设置失败'
  } finally {
    loading.value = false
  }
}

async function save(): Promise<void> {
  error.value = null
  notice.value = null
  if (form.value.mode === 'provider' && !form.value.providerId) {
    error.value = '请选择一个服务商'
    return
  }
  if (form.value.mode === 'custom' && !form.value.baseUrl.trim()) {
    error.value = '请填写 API 地址'
    return
  }
  if (form.value.mode === 'custom' && !savedMaskedKey.value && !form.value.apiKey.trim()) {
    error.value = '请填写 API Key'
    return
  }
  if (!form.value.model.trim()) {
    error.value = '请填写图像生成模型名'
    return
  }
  if (!form.value.size.trim()) {
    error.value = '请填写图片尺寸或画面比例'
    return
  }

  const keywords = parseKeywords(keywordText.value)
  saving.value = true
  try {
    const payload = {
      enabled: form.value.enabled,
      mode: form.value.mode,
      triggerMode: form.value.triggerMode,
      keywords,
      keywordAlways: form.value.keywordAlways,
      revealAnimation: form.value.revealAnimation,
      preset: form.value.preset,
      model: form.value.model.trim(),
      size: form.value.size.trim(),
      quality: form.value.quality,
      appearanceEnabled: form.value.appearanceEnabled,
      appearanceDefault: form.value.appearanceDefault,
      ...(form.value.mode === 'provider'
        ? { providerId: form.value.providerId }
        : {
            baseUrl: form.value.baseUrl.trim(),
            ...(form.value.apiKey.trim() ? { apiKey: form.value.apiKey.trim() } : {}),
          }),
    }
    const result = await imageGenerationApi.save(payload)
    applySettings(result.settings)
    notice.value = '图像生成设置已保存'
  } catch (e) {
    error.value = e instanceof Error ? e : '保存失败'
  } finally {
    saving.value = false
  }
}

async function test(): Promise<void> {
  error.value = null
  notice.value = null
  testing.value = true
  try {
    const result = await imageGenerationApi.test()
    applySettings(result.settings)
    if (result.settings.lastTestOk) notice.value = '连接成功，图片接口可用'
    else error.value = result.settings.lastTestMessage ?? '连接失败'
  } catch (e) {
    error.value = e instanceof Error ? e : '测试失败'
  } finally {
    testing.value = false
  }
}

function testText(): string {
  if (!testResult.value.at) return '还没有测试过'
  const time = new Date(testResult.value.at)
  const stamp = `${time.getMonth() + 1}/${time.getDate()} ${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`
  return `上次测试 ${stamp} · ${testResult.value.message ?? (testResult.value.ok ? '成功' : '失败')}`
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
      id="imageGeneration"
      title="图像生成"
      description="配置一个图像生成接口，模型就能在对话里画图。支持 OpenAI、Google Nano Banana、火山方舟、通义万相、腾讯混元与 Stability。密钥加密保存在服务端。"
      icon="image"
    >
      <p v-if="loading" class="py-2 text-[12px] text-muted">读取中…</p>

      <template v-else>
        <!-- 总开关与生成方式 -->
        <section class="space-y-3 rounded-lg border border-line bg-surface-2 p-3">
          <div class="flex items-center gap-2">
            <span class="flex h-6 w-6 items-center justify-center rounded-md bg-accent-soft text-accent">
              <Icon name="sparkles" :size="14" />
            </span>
            <h3 class="text-[13px] font-semibold text-text-strong">基本设置</h3>
          </div>

          <label class="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
            <span class="min-w-0">
              <span class="block text-[13px] font-medium text-text-strong">启用图像生成</span>
              <span class="mt-0.5 block text-[11px] leading-relaxed text-muted">
                关闭后模型看不到生图能力；开启后所有对话都可用。
              </span>
            </span>
            <Switch v-model="form.enabled" size="sm" aria-label="启用图像生成" />
          </label>

          <Field
            label="生成方式"
            for-id="image-trigger-mode"
            hint="工具调用需要模型支持 function calling；伪工具标记用普通文本通讯，任何模型都能用"
          >
            <Select
              id="image-trigger-mode"
              v-model="form.triggerMode"
              :options="TRIGGER_MODE_OPTIONS"
            />
          </Field>

          <Alert v-if="form.triggerMode === 'keyword'" tone="info">
            伪工具模式不调用任何工具：命中触发词时给模型一段说明，模型在正文里写
            <code class="rounded bg-surface-2 px-1">[[image:画面描述]]</code>，服务端解析后自动出图并隐藏标记。
          </Alert>
        </section>

        <!-- 伪工具触发词 -->
        <section v-if="form.triggerMode === 'keyword'" class="animate-rise-in space-y-3 rounded-lg border border-line bg-surface-2 p-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="flex h-6 w-6 items-center justify-center rounded-md bg-accent-soft text-accent">
                <Icon name="search" :size="14" />
              </span>
              <h3 class="text-[13px] font-semibold text-text-strong">触发词</h3>
            </div>
            <Button size="sm" variant="ghost" icon="refresh" @click="restoreDefaultKeywords">恢复内置词</Button>
          </div>

          <p class="text-[11px] leading-relaxed text-muted">
            {{ keywordSummary }}。一行一个词，也可用逗号分隔；留空就是每次对话都注入生图说明，token 消耗会明显增加。
          </p>

          <Field
            for-id="image-keywords"
            label="关键词列表"
            optional
            hint="无需完全匹配，包含其中一个词即可"
          >
            <Textarea
              id="image-keywords"
              v-model="keywordText"
              :rows="3"
              placeholder="画一张&#10;画图&#10;生成图片"
            />
          </Field>

          <label class="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
            <span class="min-w-0">
              <span class="block text-[13px] font-medium text-text-strong">每次对话都注入生图说明</span>
              <span class="mt-0.5 block text-[11px] leading-relaxed text-muted">
                关键词非空时也忽略触发词，每轮都让模型可以生图。
              </span>
            </span>
            <Switch v-model="form.keywordAlways" size="sm" aria-label="每次对话都注入生图说明" />
          </label>
        </section>

        <!-- 角色外貌 -->
        <section class="space-y-3 rounded-lg border border-line bg-surface-2 p-3">
          <div class="flex items-center gap-2">
            <span class="flex h-6 w-6 items-center justify-center rounded-md bg-accent-soft text-accent">
              <Icon name="user" :size="14" />
            </span>
            <h3 class="text-[13px] font-semibold text-text-strong">角色外貌</h3>
          </div>

          <label class="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
            <span class="min-w-0">
              <span class="block text-[13px] font-medium text-text-strong">允许生图携带角色外貌</span>
              <span class="mt-0.5 block text-[11px] leading-relaxed text-muted">
                开启后画角色本人时会带入人设卡里的外貌设定与参考图；关闭后完全不带。
              </span>
            </span>
            <Switch v-model="form.appearanceEnabled" size="sm" aria-label="允许生图携带角色外貌" />
          </label>

          <p v-if="form.appearanceEnabled" class="animate-rise-in text-[11px] leading-relaxed text-muted">
            参考图只在 OpenAI、Azure、Gemini、Stability 这几套协议下走图生图；其他预设会忽略参考图，按文字描述生成。
          </p>

          <Field
            v-if="form.appearanceEnabled"
            label="默认策略"
            for-id="image-appearance-default"
            hint="模型没有明确指定是否携带外貌时，按这里的选择处理"
          >
            <Select
              id="image-appearance-default"
              v-model="form.appearanceDefault"
              :options="APPEARANCE_DEFAULT_OPTIONS"
            />
          </Field>
        </section>

        <!-- 生成动画 -->
        <section class="space-y-3 rounded-lg border border-line bg-surface-2 p-3">
          <div class="flex items-center gap-2">
            <span class="flex h-6 w-6 items-center justify-center rounded-md bg-accent-soft text-accent">
              <Icon name="image" :size="14" />
            </span>
            <h3 class="text-[13px] font-semibold text-text-strong">生成动画</h3>
          </div>

          <label class="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
            <span class="min-w-0">
              <span class="block text-[13px] font-medium text-text-strong">网格揭示动画</span>
              <span class="mt-0.5 block text-[11px] leading-relaxed text-muted">
                开启后，生成图像时先在消息里显示网格动画，图片到达后逐步揭示成真实图片。
              </span>
            </span>
            <Switch v-model="form.revealAnimation" size="sm" aria-label="网格揭示动画" />
          </label>

          <p class="text-[11px] leading-relaxed text-muted">
            动画效果来自
            <a
              href="https://www.rareui.com/components/gridreveal"
              target="_blank"
              rel="noopener noreferrer"
              class="text-accent underline underline-offset-2"
            >Rare UI · Grid Reveal</a>
          </p>
        </section>

        <!-- 接口配置 -->
        <section class="space-y-3 rounded-lg border border-line bg-surface-2 p-3">
          <div class="flex items-center gap-2">
            <span class="flex h-6 w-6 items-center justify-center rounded-md bg-accent-soft text-accent">
              <Icon name="plug" :size="14" />
            </span>
            <h3 class="text-[13px] font-semibold text-text-strong">接口配置</h3>
          </div>

          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="接口来源" for-id="image-mode">
              <Select id="image-mode" v-model="form.mode" :options="MODE_OPTIONS" />
            </Field>
            <Field label="协议预设" for-id="image-preset" :hint="currentPreset.sizeHint">
              <Select
                id="image-preset"
                v-model="form.preset"
                :options="PRESET_OPTIONS"
                :trigger-icon="imagePresetIcon(form.preset)"
                @update:model-value="onPresetChange"
              />
            </Field>
          </div>

          <template v-if="form.mode === 'provider'">
            <Alert v-if="!canUseProvider" tone="info">
              还没有 AI 服务商。先到「AI 模型 → 服务商」添加一个，或改用自定义 API 地址与密钥。
            </Alert>
            <Field
              v-else
              label="服务商"
              for-id="image-provider"
              hint="复用该服务商的 API 地址与密钥；请求协议仍由上方的预设决定"
            >
              <Select
                id="image-provider"
                v-model="form.providerId"
                :options="PROVIDER_OPTIONS"
                :trigger-icon="imageProviderIcon(providers.find((item) => item.id === form.providerId)?.name ?? '')"
                placeholder="选择服务商"
              />
            </Field>
          </template>

          <template v-else>
            <Field
              label="API 地址"
              for-id="image-base"
              :hint="`默认值：${currentPreset.baseUrl}；工具会按预设拼出完整请求路径`"
            >
              <TextInput
                id="image-base"
                v-model="form.baseUrl"
                :placeholder="currentPreset.baseUrl"
                spellcheck="false"
              />
            </Field>
            <Field
              label="API Key"
              for-id="image-key"
              :hint="
                savedMaskedKey
                  ? `已保存：${savedMaskedKey}，留空表示不修改`
                  : '服务端加密保存，接口只回显掩码'
              "
            >
              <TextInput
                id="image-key"
                v-model="form.apiKey"
                type="password"
                placeholder="API Key"
                autocomplete="off"
                spellcheck="false"
              />
            </Field>
          </template>

          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field
              label="图像模型"
              for-id="image-model"
              :hint="form.preset === 'azure' ? '填 Azure 上的部署名' : '图像接口用的模型名，和聊天模型通常不同'"
            >
              <TextInput
                id="image-model"
                v-model="form.model"
                :placeholder="currentPreset.model"
                spellcheck="false"
              />
            </Field>
            <Field :label="currentPreset.sizeLabel" for-id="image-size" :hint="`可填：${currentPreset.sizes.join(' / ')}`">
              <TextInput
                id="image-size"
                v-model="form.size"
                :placeholder="currentPreset.sizes[0]"
                spellcheck="false"
              />
            </Field>
          </div>
          <Field v-if="currentPreset.supportsQuality" label="生成质量" for-id="image-quality">
            <Select id="image-quality" v-model="form.quality" :options="QUALITY_OPTIONS" />
          </Field>
          <p class="text-[11px] leading-relaxed text-muted">
            工具默认只让模型传画面描述（prompt），开启外貌开关后会多一个可选参数；尺寸和质量始终从这里固定，避免模型乱填把额度花光。不同预设的参数格式由服务端适配，可用「测试连接」验证。
          </p>
        </section>

        <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2.5">
          <p class="text-[11px]" :class="testResult.ok ? 'text-success' : 'text-muted'">
            {{ testText() }}
          </p>
          <div class="flex items-center gap-2">
            <Button size="sm" variant="ghost" icon="refresh" :loading="testing" @click="test">
              测试连接
            </Button>
            <Button icon="check" size="sm" variant="primary" :loading="saving" @click="save">保存设置</Button>
          </div>
        </div>

        <p class="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted">
          <Icon name="sparkles" :size="13" class="mt-0.5 shrink-0" />
          测试连接会用当前配置真发一张最小图片，可能产生一次调用费用。生成方式、触发词等改动需要点「保存设置」才会生效。
        </p>
      </template>
    </SettingsCard>
  </div>
</template>
