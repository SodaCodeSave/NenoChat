<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useSlidingIndicator } from '@/composables/sliding-indicator'
import {
  MIMO_VOICES,
  VOICE_LANGUAGES,
  findVoicePreset,
  type VoiceProviderId,
  type VoiceSettings as VoiceSettingsView,
} from '@nenochat/shared'
import SvgIcon from '@/components/ui/SvgIcon.vue'
import { VOICE_PROVIDER_CARDS } from '@/config/voice'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import Field from '@/components/ui/form/Field.vue'
import TextInput from '@/components/ui/form/TextInput.vue'
import Textarea from '@/components/ui/form/Textarea.vue'
import NumberInput from '@/components/ui/form/NumberInput.vue'
import Select from '@/components/ui/form/Select.vue'
import Button from '@/components/ui/form/Button.vue'
import Switch from '@/components/ui/form/Switch.vue'
import Alert from '@/components/ui/form/Alert.vue'
import { voiceSettingsApi } from '@/api/voice-settings'
import { useVoiceStore } from '@/stores/voice'

const voice = useVoiceStore()

const loading = ref(true)
const saving = ref(false)
const testing = ref(false)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
const saved = ref<VoiceSettingsView | null>(null)

const form = ref({
  provider: 'mimo' as VoiceProviderId,
  enabled: false,
  mode: 'tool' as 'tool' | 'keyword',
  baseUrl: '',
  appId: '',
  cluster: '',
  asrCluster: '',
  ttsModel: '',
  ttsVoice: '',
  ttsInstruction: '',
  asrModel: '',
  apiKey: '',
  accessToken: '',
  voiceProbability: 0,
  voiceTool: false,
  asrEnabled: true,
  asrLanguage: 'auto' as 'auto' | 'zh' | 'en',
})

const MODE_OPTIONS = [
  { value: 'tool', label: '工具模式（AI 按需调用）' },
  { value: 'keyword', label: '关键词模式（概率自动发语音）' },
]
const MIMO_ONLY = computed(() => form.value.provider === 'mimo')
const VOICE_OPTIONS = computed(() => ['volcengine', 'bailian'].includes(form.value.provider))
const VOLCENGINE_ONLY = computed(() => form.value.provider === 'volcengine')
const credentialLabel = computed(() => findVoicePreset(form.value.provider).credentialLabel)
const credentialHint = computed(() => findVoicePreset(form.value.provider).credentialHint)
const voiceHint = computed(() => findVoicePreset(form.value.provider).voiceHint)

/** 服务商卡片选中高亮：整块跟着选中的卡片滑动 */
const pickerEl = ref<HTMLElement | null>(null)
const { state: pickerState, style: pickerStyle } = useSlidingIndicator(
  pickerEl,
  '[data-active="true"]',
  () => form.value.provider,
)

function applySettings(settings: VoiceSettingsView): void {
  saved.value = settings
  form.value = {
    provider: settings.provider,
    enabled: settings.enabled,
    mode: settings.mode,
    baseUrl: settings.baseUrl,
    appId: settings.appId ?? '',
    cluster: settings.cluster ?? '',
    asrCluster: settings.asrCluster ?? '',
    ttsModel: settings.ttsModel ?? '',
    ttsVoice: settings.ttsVoice ?? '',
    ttsInstruction: settings.ttsInstruction ?? '',
    asrModel: settings.asrModel ?? '',
    apiKey: '',
    accessToken: '',
    voiceProbability: Math.round(settings.voiceProbability * 100),
    voiceTool: settings.voiceTool,
    asrEnabled: settings.asrEnabled,
    asrLanguage: settings.asrLanguage,
  }
}

/** 切换服务商时套用该服务商的预设值，已保存的掩码只做提示 */
function onProviderChange(provider: VoiceProviderId): void {
  const preset = findVoicePreset(provider)
  form.value.baseUrl = preset.baseUrl
  form.value.ttsVoice = preset.ttsVoice
  form.value.ttsModel = preset.ttsModel
  form.value.asrModel = preset.asrModel
  form.value.cluster = ''
  form.value.asrCluster = ''
  form.value.appId = ''
  form.value.apiKey = ''
  form.value.accessToken = ''
}

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    applySettings((await voiceSettingsApi.load()).settings)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '读取语音设置失败'
  } finally {
    loading.value = false
  }
}

function buildPatch() {
  return {
    provider: form.value.provider,
    enabled: form.value.enabled,
    mode: form.value.mode,
    baseUrl: form.value.baseUrl.trim(),
    appId: form.value.appId.trim() || null,
    cluster: form.value.cluster.trim() || null,
    asrCluster: form.value.asrCluster.trim() || null,
    ttsModel: form.value.ttsModel.trim() || null,
    ttsVoice: form.value.ttsVoice.trim() || null,
    ttsInstruction: form.value.ttsInstruction.trim() || null,
    asrModel: form.value.asrModel.trim() || null,
    apiKey: form.value.apiKey.trim() || undefined,
    accessToken: form.value.accessToken.trim() || undefined,
    voiceProbability: Math.min(1, Math.max(0, (form.value.voiceProbability ?? 0) / 100)),
    voiceTool: form.value.voiceTool,
    asrEnabled: form.value.asrEnabled,
    asrLanguage: form.value.asrLanguage,
  }
}

async function save(): Promise<void> {
  saving.value = true
  error.value = null
  notice.value = null
  try {
    applySettings((await voiceSettingsApi.save(buildPatch())).settings)
    await voice.load(true)
    notice.value = '语音设置已保存'
  } catch (e) {
    error.value = e instanceof Error ? e.message : '保存失败'
  } finally {
    saving.value = false
  }
}

async function test(): Promise<void> {
  testing.value = true
  error.value = null
  notice.value = null
  try {
    const settings = (await voiceSettingsApi.test()).settings
    applySettings(settings)
    notice.value = settings.lastTestMessage ?? '测试完成'
  } catch (e) {
    error.value = e instanceof Error ? e.message : '测试失败'
  } finally {
    testing.value = false
  }
}

function formatTestTime(value: number | null): string {
  if (!value) return '还没测试过'
  const time = new Date(value)
  return `${time.getMonth() + 1}/${time.getDate()} ${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`
}

watch(
  () => form.value.provider,
  (provider, previous) => {
    if (provider !== previous) onProviderChange(provider)
  },
)

onMounted(() => {
  void load()
  void voice.load(true)
})
</script>

<template>
  <div class="space-y-3">
    <Alert v-if="error" tone="danger">{{ error }}</Alert>
    <Alert v-else-if="notice" tone="success">{{ notice }}</Alert>

    <SettingsCard
      id="voice"
      title="语音生成与识别"
      description="配置一套语音服务，AI 用它把回复念出来，也用它把你说的话转成文字。密钥加密保存在服务端。"
      icon="volume"
    >
      <p v-if="loading" class="py-2 text-[12px] text-muted">读取中…</p>

      <template v-else>
        <div class="space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <label class="flex items-center gap-2 text-[13px] text-text">
              启用语音服务
              <Switch v-model="form.enabled" size="sm" />
            </label>
            <Button size="sm" variant="ghost" icon="refresh" :loading="testing" @click="test">
              测试连接
            </Button>
          </div>

          <p
            v-if="saved?.lastTestMessage"
            class="truncate text-[11px]"
            :class="saved.lastTestOk === false ? 'text-danger' : 'text-muted'"
            :title="saved.lastTestMessage"
          >
            {{ formatTestTime(saved.lastTestAt) }} · {{ saved.lastTestMessage }}
          </p>

          <div id="voice-provider">
            <p class="mb-2 text-[12px] font-medium text-text-strong">服务商</p>
            <div ref="pickerEl" class="relative grid grid-cols-1 gap-2 sm:grid-cols-3">
              <span
                v-if="pickerState.visible"
                class="pick-indicator"
                :class="{ 'pick-indicator--static': !pickerState.ready }"
                :style="pickerStyle"
                aria-hidden="true"
              />
              <button
                v-for="(card, index) in VOICE_PROVIDER_CARDS"
                :key="card.id"
                type="button"
                :aria-pressed="form.provider === card.id"
                :data-active="form.provider === card.id ? 'true' : 'false'"
                class="stagger-rise relative z-10 flex flex-col items-start gap-2 rounded-lg border p-3 text-left transition-colors"
                :style="{ '--i': index }"
                :class="
                  form.provider === card.id
                    ? 'border-transparent bg-transparent'
                    : 'border-line bg-surface-2 hover:border-accent/50'
                "
                @click="form.provider = card.id"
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
          </div>

          <Field label="API 地址" for-id="voice-base" optional hint="留空使用服务商默认地址；百炼需把 {WorkspaceId} 换成自己的业务空间 ID">
            <TextInput id="voice-base" v-model="form.baseUrl" spellcheck="false" />
          </Field>

          <template v-if="VOLCENGINE_ONLY">
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="APP ID" for-id="voice-app-id" hint="火山引擎控制台创建应用后获得">
                <TextInput id="voice-app-id" v-model="form.appId" spellcheck="false" />
              </Field>
              <Field label="合成集群" for-id="voice-cluster" optional hint="默认 volcano_tts；声音复刻等场景按控制台填写">
                <TextInput id="voice-cluster" v-model="form.cluster" spellcheck="false" />
              </Field>
            </div>
            <Field label="识别集群" for-id="voice-asr-cluster" optional hint="默认 volc_asr_general；一句话识别的 Cluster ID">
              <TextInput id="voice-asr-cluster" v-model="form.asrCluster" spellcheck="false" />
            </Field>
          </template>

          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field :label="credentialLabel" for-id="voice-key" :hint="credentialHint">
              <TextInput
                v-if="VOLCENGINE_ONLY"
                id="voice-key"
                v-model="form.accessToken"
                type="password"
                autocomplete="off"
                spellcheck="false"
                :placeholder="saved?.accessTokenMasked ? '已保存，留空表示不修改' : ''"
              />
              <TextInput
                v-else
                id="voice-key"
                v-model="form.apiKey"
                type="password"
                autocomplete="off"
                spellcheck="false"
                :placeholder="saved?.apiKeyMasked ? '已保存，留空表示不修改' : ''"
              />
            </Field>
            <Field
              v-if="VOLCENGINE_ONLY"
              label="API Key（可不填）"
              for-id="voice-extra-key"
              optional
              hint="火山引擎走 Access Token，一般不需要 API Key"
            >
              <TextInput id="voice-extra-key" v-model="form.apiKey" type="password" autocomplete="off" spellcheck="false" />
            </Field>
          </div>

          <Field v-if="VOICE_OPTIONS" label="音色" for-id="voice-voice" optional :hint="voiceHint">
            <TextInput v-if="!MIMO_ONLY" id="voice-voice" v-model="form.ttsVoice" spellcheck="false" />
            <Select v-else id="voice-voice" v-model="form.ttsVoice" :options="MIMO_VOICES" />
          </Field>

          <Field v-if="MIMO_ONLY" label="风格指令" for-id="voice-instruction" optional hint="用自然语言描述语气，如「温柔但带一点沙哑，语速偏慢」">
            <Textarea
              id="voice-instruction"
              v-model="form.ttsInstruction"
              :rows="3"
              placeholder="例：用轻快活泼的语气说话，像朋友聊天"
            />
          </Field>

          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="合成模型" for-id="voice-tts-model" optional>
              <TextInput id="voice-tts-model" v-model="form.ttsModel" spellcheck="false" />
            </Field>
            <Field label="识别模型" for-id="voice-asr-model" optional>
              <TextInput id="voice-asr-model" v-model="form.asrModel" spellcheck="false" />
            </Field>
          </div>

          <div class="space-y-2 border-t border-line pt-3">
            <Field label="调用方式" for-id="voice-mode">
              <Select id="voice-mode" v-model="form.mode" :options="MODE_OPTIONS" />
            </Field>
            <label v-if="form.mode === 'keyword'" class="flex items-center justify-between gap-3 text-[12px] text-text">
              自动发语音概率（每条回复命中后转成语音）
              <NumberInput v-model="form.voiceProbability" :min="0" :max="100" suffix="%" />
            </label>
            <label class="flex items-center justify-between gap-3 text-[12px] text-text">
              允许 AI 在回复里写语音标记主动发语音
              <Switch v-model="form.voiceTool" size="sm" />
            </label>
            <label class="flex items-center justify-between gap-3 text-[12px] text-text">
              语音转文字（输入框麦克风与语音消息转写）
              <Switch v-model="form.asrEnabled" size="sm" />
            </label>
            <Field v-if="form.asrEnabled" label="识别语种" for-id="voice-language" hint="明确语种识别更准，中英混说交给自动识别">
              <Select id="voice-language" v-model="form.asrLanguage" :options="VOICE_LANGUAGES" />
            </Field>
          </div>

          <div class="flex items-center justify-end gap-2 border-t border-line pt-3">
            <Button size="sm" variant="ghost" icon="close" @click="load">放弃修改</Button>
            <Button size="sm" variant="primary" icon="check" :loading="saving" @click="save">
              保存设置
            </Button>
          </div>
        </div>
      </template>
    </SettingsCard>
  </div>
</template>
