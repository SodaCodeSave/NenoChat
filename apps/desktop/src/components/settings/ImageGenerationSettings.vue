<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  IMAGE_QUALITIES,
  IMAGE_SIZES,
  type ImageGenerationSettings as ImageSettings,
} from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import Field from '@/components/ui/form/Field.vue'
import TextInput from '@/components/ui/form/TextInput.vue'
import Select from '@/components/ui/form/Select.vue'
import Button from '@/components/ui/form/Button.vue'
import Switch from '@/components/ui/form/Switch.vue'
import Alert from '@/components/ui/form/Alert.vue'
import { imageGenerationApi } from '@/api/image-generation'

const loading = ref(true)
const saving = ref(false)
const testing = ref(false)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)

const providers = ref<Array<{ id: string; name: string }>>([])
const form = ref({
  enabled: false,
  mode: 'provider' as 'provider' | 'custom',
  providerId: '',
  baseUrl: '',
  apiKey: '',
  model: 'gpt-image-1',
  size: '1024x1024' as (typeof IMAGE_SIZES)[number],
  quality: 'medium' as (typeof IMAGE_QUALITIES)[number],
})
const savedMaskedKey = ref<string | null>(null)
const testResult = ref<{ ok: boolean; at: number | null; message: string | null }>({
  ok: false,
  at: null,
  message: null,
})

const MODE_OPTIONS = [
  { value: 'provider', label: '使用现有 AI 服务商' },
  { value: 'custom', label: '自定义 API 地址' },
]
const PROVIDER_OPTIONS = computed(() =>
  providers.value.map((item) => ({ value: item.id, label: item.name })),
)
const SIZE_OPTIONS = IMAGE_SIZES.map((value) => ({ value, label: value }))
const QUALITY_OPTIONS = IMAGE_QUALITIES.map((value) => ({
  value,
  label: value === 'low' ? '低（更快更省）' : value === 'high' ? '高（更精细）' : '标准',
}))

const canUseProvider = computed(() => providers.value.length > 0)

function applySettings(settings: ImageSettings): void {
  form.value = {
    enabled: settings.enabled,
    mode: settings.mode,
    providerId: settings.providerId ?? '',
    baseUrl: settings.baseUrl,
    apiKey: '',
    model: settings.model,
    size: settings.size,
    quality: settings.quality,
  }
  savedMaskedKey.value = settings.apiKeyMasked
  testResult.value = {
    ok: settings.lastTestOk === true,
    at: settings.lastTestAt,
    message: settings.lastTestMessage,
  }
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
    error.value = e instanceof Error ? e.message : '读取图像生成设置失败'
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

  saving.value = true
  try {
    const payload = {
      enabled: form.value.enabled,
      mode: form.value.mode,
      model: form.value.model.trim(),
      size: form.value.size,
      quality: form.value.quality,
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
    error.value = e instanceof Error ? e.message : '保存失败'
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
    error.value = e instanceof Error ? e.message : '测试失败'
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
    <Alert v-if="error" tone="danger">{{ error }}</Alert>
    <Alert v-else-if="notice" tone="success">{{ notice }}</Alert>

    <SettingsCard
      id="imageGeneration"
      title="图像生成"
      description="配置一个 OpenAI 兼容的图像生成接口，模型就能在对话里调用工具直接画图。密钥加密保存在服务端。"
      icon="image"
    >
      <p v-if="loading" class="py-2 text-[12px] text-muted">读取中…</p>

      <template v-else>
        <label class="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 px-3 py-2.5">
          <span class="min-w-0">
            <span class="block text-[13px] font-medium text-text-strong">启用图像生成工具</span>
            <span class="mt-0.5 block text-[11px] leading-relaxed text-muted">
              关闭后模型看不到这个工具；开启后所有对话都可用。
            </span>
          </span>
          <Switch v-model="form.enabled" size="sm" aria-label="启用图像生成" />
        </label>

        <div class="space-y-3 rounded-lg border border-line bg-surface-2 p-3">
          <Field label="接口来源" for-id="image-mode">
            <Select id="image-mode" v-model="form.mode" :options="MODE_OPTIONS" />
          </Field>

          <template v-if="form.mode === 'provider'">
            <Alert v-if="!canUseProvider" tone="info">
              还没有 AI 服务商。先到「AI 模型 → 服务商」添加一个，或改用自定义 API 地址。
            </Alert>
            <Field
              v-else
              label="服务商"
              for-id="image-provider"
              hint="复用该服务商的 API 地址与密钥，只另外指定图像模型名"
            >
              <Select
                id="image-provider"
                v-model="form.providerId"
                :options="PROVIDER_OPTIONS"
                placeholder="选择服务商"
              />
            </Field>
          </template>

          <template v-else>
            <Field
              label="API 地址"
              for-id="image-base"
              hint="填到 /v1 为止，工具会自己拼接 /images/generations，例如 https://api.openai.com/v1"
            >
              <TextInput
                id="image-base"
                v-model="form.baseUrl"
                placeholder="https://api.openai.com/v1"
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
                placeholder="sk-..."
                autocomplete="off"
                spellcheck="false"
              />
            </Field>
          </template>

          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field
              label="图像模型"
              for-id="image-model"
              hint="图像接口用的模型名，和聊天模型通常不同"
            >
              <TextInput
                id="image-model"
                v-model="form.model"
                placeholder="gpt-image-1"
                spellcheck="false"
              />
            </Field>
            <Field label="图片尺寸" for-id="image-size">
              <Select id="image-size" v-model="form.size" :options="SIZE_OPTIONS" />
            </Field>
          </div>
          <Field label="生成质量" for-id="image-quality">
            <Select id="image-quality" v-model="form.quality" :options="QUALITY_OPTIONS" />
          </Field>
          <p class="text-[11px] leading-relaxed text-muted">
            工具只让模型传画面描述（prompt），尺寸和质量从这里固定，避免模型乱填把额度花光。部分接口不支持的质量档位会自动被上游拒绝，可用「测试连接」验证。
          </p>
        </div>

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
          测试连接会用当前配置真发一张最小图片，可能产生一次调用费用。
        </p>
      </template>
    </SettingsCard>
  </div>
</template>
