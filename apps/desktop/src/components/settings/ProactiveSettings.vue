<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import {
  DEFAULT_AI_CONTEXT_LIMITS,
  GROUP_AI_DEFAULTS,
  MOMENT_AI_DEFAULTS,
  PROACTIVE_DEFAULTS,
  SEGMENT_REPLY_DEFAULTS,
  type AiGlobalSettings,
} from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import SettingRow from '@/components/ui/form/SettingRow.vue'
import Field from '@/components/ui/form/Field.vue'
import NumberInput from '@/components/ui/form/NumberInput.vue'
import PresetSlider from '@/components/ui/form/PresetSlider.vue'
import Select from '@/components/ui/form/Select.vue'
import Switch from '@/components/ui/form/Switch.vue'
import TextInput from '@/components/ui/form/TextInput.vue'
import Button from '@/components/ui/form/Button.vue'
import Alert from '@/components/ui/form/Alert.vue'
import ConfirmDialog from '@/components/ui/form/ConfirmDialog.vue'
import AdvancedModeToggle from '@/components/settings/AdvancedModeToggle.vue'
import { PROACTIVE_CAP_STEPS } from '@/config/preset-steps'
import { aiApi } from '@/api/ai'
import { useAiStore } from '@/stores/ai'

/**
 * AI 自动互动总闸。
 * 主动私聊与动态广场共用这一份配置，角色默认跟随它；
 * 想单独调的角色在角色编辑器里切成「单独设置」。
 */
const ai = useAiStore()

type Editable = Omit<AiGlobalSettings, 'updatedAt'>

const DEFAULTS: Editable = {
  proactiveEnabled: false,
  minIdleHours: PROACTIVE_DEFAULTS.minIdleHours,
  maxPerDay: PROACTIVE_DEFAULTS.maxPerDay,
  triggerMode: PROACTIVE_DEFAULTS.triggerMode,
  chanceUnit: PROACTIVE_DEFAULTS.chanceUnit,
  chanceProbability: PROACTIVE_DEFAULTS.chanceProbability,
  chanceCooldownMinutes: PROACTIVE_DEFAULTS.chanceCooldownMinutes,
  windowStart: null,
  windowEnd: null,
  momentsEnabled: false,
  momentsPostsPerDay: MOMENT_AI_DEFAULTS.postsPerDay,
  momentsCommentsPerDay: MOMENT_AI_DEFAULTS.commentsPerDay,
  momentsLikesPerDay: MOMENT_AI_DEFAULTS.likesPerDay,
  groupEnabled: true,
  groupRepliesPerDay: GROUP_AI_DEFAULTS.repliesPerDay,
  groupRepliesPerMessage: GROUP_AI_DEFAULTS.repliesPerMessage,
  groupReplyProbability: null,
  groupReplyCooldownMinutes: null,
  groupAutonomyPerDay: GROUP_AI_DEFAULTS.autonomyPerDay,
  debugMode: false,
  galgameEnabled: false,
  defaultModelProviderId: null,
  defaultModel: null,
  visionModelProviderId: null,
  visionModel: null,
  memoryModelProviderId: null,
  memoryModel: null,
  embeddingModelProviderId: null,
  embeddingModel: null,
  momentsModelProviderId: null,
  momentsModel: null,
  advancedMode: false,
  segmentEnabled: SEGMENT_REPLY_DEFAULTS.enabled,
  segmentPattern: SEGMENT_REPLY_DEFAULTS.pattern,
  streamEnabled: false,
  relationshipEnabled: false,
  contextLimits: { ...DEFAULT_AI_CONTEXT_LIMITS },
}

const form = reactive<Editable>({ ...DEFAULTS })
const saving = ref(false)
const saved = ref(false)
const error = ref<unknown>(null)
const confirmFollowAll = ref(false)
const previewPersona = ref<string | number | null>(null)
const previewBusy = ref(false)
const previewError = ref<unknown>(null)
const previewResult = ref<{ reason: string; segments: string[]; idleHours: number; trigger?: string; personaName: string } | null>(null)
const previewReasons: Record<string, string> = {
  ok: '当前满足触发条件', disabled: '主动消息未开启', quota_zero: '每日额度设为零',
  quota_exhausted: '今天额度用完了', quiet_window: '现在处于免打扰时段', cooldown: '还在冷却',
  chance_interval: '还没到下一次掷骰时间', chance_miss: '这次概率判定没有命中',
  not_idle_enough: '空闲时间还不够', no_user_message: '还没有用户消息',
  failure_backoff: '上次生成失败，正在等待重试', local_key_offline: '服务端无法使用密钥',
  roleplay_disabled: '角色扮演已关闭', roleplay_session: '未接入世界的扮演会话不发送主动消息',
  no_conversation: '没有可用的角色会话', no_provider: '会话没有可用的服务商',
  model_disabled: '模型已停用', no_topic_fit: '角色认为当前话题都不合适', empty_reply: '角色没有生成内容',
}
async function runPreview(): Promise<void> {
  if (!previewPersona.value) return
  const personaId = String(previewPersona.value)
  if (saving.value || previewBusy.value) return
  const generation = ++previewGeneration
  const personaName = ai.userPersonas.find(p => p.id === personaId)?.name ?? personaId
  const { updatedAt: _ignored, ...savedSettings } = ai.globalSettings ?? { ...DEFAULTS, updatedAt: 0 }
  if (JSON.stringify(form) !== JSON.stringify(savedSettings)) {
    saving.value = true
    error.value = null
    try {
      await ai.saveSettings({ ...form })
    } catch (e) {
      error.value = e instanceof Error ? e : '保存失败，未试跑'
      saving.value = false
      return
    } finally {
      saving.value = false
    }
  }
  if (generation !== previewGeneration || String(previewPersona.value) !== personaId) return
  previewBusy.value = true
  previewError.value = null
  previewResult.value = null
  try {
    const result = await aiApi.previewProactive(personaId)
    if (generation === previewGeneration && String(previewPersona.value) === personaId) previewResult.value = { ...result, personaName }
  }
  catch (e) { if (generation === previewGeneration) previewError.value = e }
  finally { previewBusy.value = false }
}
let previewGeneration = 0
watch(previewPersona, () => { previewGeneration++; previewResult.value = null; previewError.value = null }, { flush: 'sync' })


/** 基础模式只给档位进度条；高级模式才露出逐项数值与「无上限」开关。纯展示开关，不落库 */
const advancedMode = ref(false)

const triggerOptions = [
  { value: 'idle', label: '空闲几小时后找', description: '你安静够久，角色先开口' },
  { value: 'chance', label: '定时随机找话题', description: '按固定间隔掷骰' },
]
const chanceUnitOptions = [
  { value: 'minute', label: '每分钟' },
  { value: 'hour', label: '每小时' },
]

const followers = computed(() => ai.userPersonas.filter((persona) => persona.proactiveMode === 'global').length)

watch(
  () => ai.globalSettings,
  (value) => {
    if (value) {
      const { updatedAt: _ignored, ...rest } = value
      Object.assign(form, rest)
      return
    }
    // 设置被清空（切服/登出）时回到默认值，不能把上一台服务器的开关留在表单里
    Object.assign(form, DEFAULTS)
  },
  { immediate: true },
)

let savedTimer: ReturnType<typeof setTimeout> | null = null

async function commit(patch: Partial<Editable>): Promise<void> {
  saving.value = true
  error.value = null
  try {
    await ai.saveSettings(patch)
    saved.value = true
    if (savedTimer) clearTimeout(savedTimer)
    savedTimer = setTimeout(() => {
      saved.value = false
    }, 1600)
  } catch (e) {
    error.value = e instanceof Error ? e : '保存失败'
  } finally {
    saving.value = false
  }
}

function setNumber(
  key: keyof Editable,
  value: number | null,
  min: number,
  max: number,
  fallback: number,
): void {
  const raw = value ?? fallback
  const next = Math.min(max, Math.max(min, Math.round(raw)))
  form[key] = next as never
  void commit({ [key]: next } as Partial<Editable>)
}

function setNullable(
  key: 'groupReplyProbability' | 'groupReplyCooldownMinutes',
  value: number | null,
  max: number,
): void {
  const next = value === null ? null : Math.min(max, Math.max(0, Math.round(value)))
  form[key] = next
  void commit({ [key]: next })
}

/** 概率用百分比展示，内部存 0-1 */
function setChanceProbability(percent: number | null): void {
  const value = Math.min(100, Math.max(0, Math.round(percent ?? 10)))
  form.chanceProbability = value / 100
  void commit({ chanceProbability: form.chanceProbability })
}

function setTime(key: 'windowStart' | 'windowEnd', value: string): void {
  form[key] = value || null
  void commit({ [key]: value || null })
}

/** 勾上无上限后配额存 -1，取消则回到默认值 */
function setUnlimited(unlimited: boolean): void {
  form.maxPerDay = unlimited ? -1 : PROACTIVE_DEFAULTS.maxPerDay
  void commit({ maxPerDay: form.maxPerDay })
}

/** 群接话的无上限勾选 */
function setGroupUnlimited(unlimited: boolean): void {
  form.groupRepliesPerDay = unlimited ? -1 : GROUP_AI_DEFAULTS.repliesPerDay
  void commit({ groupRepliesPerDay: form.groupRepliesPerDay })
}

type QuotaKey = 'momentsPostsPerDay' | 'momentsCommentsPerDay' | 'momentsLikesPerDay' | 'groupAutonomyPerDay'

/** 动态三额度与群主动开口的无上限勾选：勾上存 -1，取消回到默认值 */
function setQuotaUnlimited(key: QuotaKey, unlimited: boolean, fallback: number): void {
  form[key] = unlimited ? -1 : fallback
  void commit({ [key]: form[key] })
}

type CapKey =
  | 'maxPerDay'
  | 'minIdleHours'
  | 'chanceCooldownMinutes'
  | 'momentsPostsPerDay'
  | 'momentsCommentsPerDay'
  | 'momentsLikesPerDay'
  | 'groupRepliesPerDay'
  | 'groupAutonomyPerDay'
  | 'groupRepliesPerMessage'
  | 'groupReplyProbability'
  | 'groupReplyCooldownMinutes'

/** 进度条落库：-1 表示不限，null 表示交给模型判断，两者都原样存回去 */
function applyCap(key: CapKey, value: string | number | null): void {
  const next = typeof value === 'number' ? value : null
  form[key] = next as never
  void commit({ [key]: next } as Partial<Editable>)
}

/** 掷骰概率的档位按百分比给，内部存 0-1 */
function applyChanceCap(value: string | number | null): void {
  if (typeof value !== 'number') return
  form.chanceProbability = value / 100
  void commit({ chanceProbability: form.chanceProbability })
}

/** 一键把所有角色切回跟随全局，省得逐个进角色编辑器 */
async function followAll(): Promise<void> {
  const targets = ai.userPersonas.filter((persona) => persona.proactiveMode !== 'global')
  if (targets.length === 0) return

  saving.value = true
  error.value = null
  try {
    for (const persona of targets) {
      await aiApi.updatePersona(persona.id, { proactiveMode: 'global' })
    }
    // 刚把所有角色的模式改掉，store 的 loaded 守卫会跳过缓存，必须 force 才能拉到新状态
    await ai.load(true)
  } catch (e) {
    error.value = e instanceof Error ? e : '切换失败'
  } finally {
    saving.value = false
    confirmFollowAll.value = false
  }
}

// 「已保存」的闪现定时器随组件清掉，避免切走设置页后还回来改状态
onBeforeUnmount(() => {
  if (savedTimer) clearTimeout(savedTimer)
})
</script>

<template>
  <SettingsCard
    id="proactive"
    title="自动互动（全局）"
    description="主动私聊与动态广场共用这份配置，角色默认跟随；想单独调的角色可在角色编辑器里覆盖"
    icon="bell"
  >
    <template #actions>
      <AdvancedModeToggle :model-value="advancedMode" @update:model-value="advancedMode = $event" />
      <span class="text-[11px] text-muted">
        <span v-if="saving">保存中…</span>
        <span v-else-if="saved" class="text-success">已保存</span>
        <span v-else>{{ followers }} 个角色跟随</span>
      </span>
    </template>

    <Alert v-if="error" tone="danger" class="mb-3"><ErrorText :error="error" /></Alert>

    <SettingRow
      label="允许角色主动找我"
      description="空闲够久后由角色先开口，或按固定间隔随机找话题；密钥托管在服务端时，你没开客户端也会发。"
    >
      <Switch
        :model-value="form.proactiveEnabled"
        aria-label="允许角色主动找我"
        @update:model-value="
          (value) => {
            form.proactiveEnabled = value
            commit({ proactiveEnabled: value })
          }
        "
      />
    </SettingRow>

    <div class="space-y-2 border-t border-line py-3">
      <Field label="试跑一次" hint="使用已保存的设置和该角色最近创建的会话；不会发送消息或占用主动消息额度；生成预览会调用模型，可能产生费用。">
        <div class="flex gap-2">
          <Select v-model="previewPersona" class="min-w-0 flex-1" placeholder="选择角色" :options="ai.userPersonas.map(p => ({ value: p.id, label: p.name }))" />
          <Button icon="sparkles" :disabled="!previewPersona || previewBusy || saving" @click="runPreview">{{ previewBusy ? '试跑中…' : '保存后试跑' }}</Button>
        </div>
      </Field>
      <Alert v-if="previewError" tone="danger"><ErrorText :error="previewError" /></Alert>
      <div v-if="previewResult" aria-live="polite" class="rounded-lg bg-surface-2 p-3 text-[12px] text-text">
        <p>{{ previewResult.personaName }}：{{ previewReasons[previewResult.reason] ?? previewResult.reason }}<span v-if="previewResult.trigger">：{{ previewResult.trigger }}</span></p>
        <p v-for="(segment, index) in previewResult.segments" :key="index" class="mt-2 whitespace-pre-wrap">{{ segment }}</p>
      </div>
    </div>

    <div v-if="form.proactiveEnabled" class="grid grid-cols-1 gap-3 border-t border-line pt-3 sm:grid-cols-2">
      <Field label="触发方式">
        <Select
          :model-value="form.triggerMode ?? 'idle'"
          :options="triggerOptions"
          @update:model-value="
            (value) => {
              form.triggerMode = value as 'idle' | 'chance'
              commit({ triggerMode: form.triggerMode })
            }
          "
        />
      </Field>

      <Field label="每个角色每天最多几条">
        <PresetSlider
          v-if="!advancedMode"
          compact
          unit="条"
          aria-label="每个角色每天最多几条"
          :steps="PROACTIVE_CAP_STEPS.maxPerDay"
          :model-value="form.maxPerDay"
          @update:model-value="applyCap('maxPerDay', $event)"
        />
        <div v-else class="flex items-center gap-2.5">
          <NumberInput
            class="min-w-0 flex-1"
            :model-value="form.maxPerDay"
            :min="0"
            :max="998"
            :disabled="form.maxPerDay < 0"
            @update:model-value="setNumber('maxPerDay', $event, 0, 998, PROACTIVE_DEFAULTS.maxPerDay)"
          />
          <label class="flex shrink-0 items-center gap-1.5 text-[12px] text-muted">
            <Switch
              size="sm"
              :model-value="form.maxPerDay < 0"
              aria-label="主动消息无上限"
              @update:model-value="setUnlimited"
            />
            无上限
          </label>
        </div>
      </Field>

      <template v-if="(form.triggerMode ?? 'idle') === 'idle'">
        <Field label="空闲多久后找" hint="按小时计，0 表示只要闲下来就可能触发">
          <PresetSlider
            v-if="!advancedMode"
            compact
            unit="小时"
            aria-label="空闲多久后找"
            :steps="PROACTIVE_CAP_STEPS.minIdleHours"
            :model-value="form.minIdleHours"
            @update:model-value="applyCap('minIdleHours', $event)"
          />
          <NumberInput
            v-else
            :model-value="form.minIdleHours"
            :min="0"
            :max="720"
            suffix="小时"
            @update:model-value="setNumber('minIdleHours', $event, 0, 720, PROACTIVE_DEFAULTS.minIdleHours)"
          />
        </Field>
      </template>
      <template v-else>
        <Field label="掷骰间隔">
          <Select
            :model-value="form.chanceUnit ?? 'hour'"
            :options="chanceUnitOptions"
            @update:model-value="
              (value) => {
                form.chanceUnit = value as 'minute' | 'hour'
                commit({ chanceUnit: form.chanceUnit })
              }
            "
          />
        </Field>
        <Field label="每次触发概率" hint="每次掷骰命中后才会真正发消息">
          <PresetSlider
            v-if="!advancedMode"
            compact
            unit="%"
            aria-label="每次触发概率"
            :steps="PROACTIVE_CAP_STEPS.chanceProbability"
            :model-value="Math.round((form.chanceProbability ?? 0.1) * 100)"
            @update:model-value="applyChanceCap"
          />
          <NumberInput
            v-else
            :model-value="Math.round((form.chanceProbability ?? 0.1) * 100)"
            :min="0"
            :max="100"
            suffix="%"
            @update:model-value="setChanceProbability"
          />
        </Field>
        <Field label="两条之间最少间隔">
          <PresetSlider
            v-if="!advancedMode"
            compact
            unit="分钟"
            aria-label="两条主动消息之间最少间隔"
            :steps="PROACTIVE_CAP_STEPS.chanceCooldownMinutes"
            :model-value="form.chanceCooldownMinutes ?? PROACTIVE_DEFAULTS.chanceCooldownMinutes"
            @update:model-value="applyCap('chanceCooldownMinutes', $event)"
          />
          <NumberInput
            v-else
            :model-value="form.chanceCooldownMinutes"
            :min="0"
            :max="1440"
            suffix="分钟"
            @update:model-value="
              setNumber('chanceCooldownMinutes', $event, 0, 1440, PROACTIVE_DEFAULTS.chanceCooldownMinutes)
            "
          />
        </Field>
      </template>

      <Field label="免打扰开始" hint="可跨零点，留空表示不限制">
        <TextInput
          type="time"
          :model-value="form.windowStart ?? ''"
          @change="setTime('windowStart', ($event.target as HTMLInputElement).value)"
        />
      </Field>
      <Field label="免打扰结束" hint="这段时间内不会主动发消息">
        <TextInput
          type="time"
          :model-value="form.windowEnd ?? ''"
          @change="setTime('windowEnd', ($event.target as HTMLInputElement).value)"
        />
      </Field>
    </div>

    <SettingRow
      class="mt-1 border-t border-line pt-3"
      label="允许角色在动态广场活动"
      description="角色会自己刷动态、随机点赞、给别人的动态留言，也会发自己的动态；额度按角色每天计。"
    >
      <Switch
        :model-value="form.momentsEnabled"
        aria-label="允许角色在动态广场活动"
        @update:model-value="
          (value) => {
            form.momentsEnabled = value
            commit({ momentsEnabled: value })
          }
        "
      />
    </SettingRow>

    <div
      v-if="form.momentsEnabled"
      class="grid grid-cols-1 gap-3 border-t border-line pt-3 sm:grid-cols-2"
    >
      <Field label="每天发动态">
        <PresetSlider
          v-if="!advancedMode"
          compact
          unit="条"
          aria-label="每天发动态上限"
          :steps="PROACTIVE_CAP_STEPS.momentsPostsPerDay"
          :model-value="form.momentsPostsPerDay"
          @update:model-value="applyCap('momentsPostsPerDay', $event)"
        />
        <div v-else class="flex items-center gap-2.5">
          <NumberInput
            class="min-w-0 flex-1"
            :model-value="form.momentsPostsPerDay"
            :min="0"
            :max="10"
            :disabled="form.momentsPostsPerDay < 0"
            @update:model-value="setNumber('momentsPostsPerDay', $event, 0, 10, MOMENT_AI_DEFAULTS.postsPerDay)"
          />
          <label class="flex shrink-0 items-center gap-1.5 text-[12px] text-muted">
            <Switch
              size="sm"
              :model-value="form.momentsPostsPerDay < 0"
              aria-label="发动态无上限"
              @update:model-value="
                setQuotaUnlimited('momentsPostsPerDay', $event, MOMENT_AI_DEFAULTS.postsPerDay)
              "
            />
            无上限
          </label>
        </div>
      </Field>
      <Field label="每天评论">
        <PresetSlider
          v-if="!advancedMode"
          compact
          unit="条"
          aria-label="每天评论上限"
          :steps="PROACTIVE_CAP_STEPS.momentsCommentsPerDay"
          :model-value="form.momentsCommentsPerDay"
          @update:model-value="applyCap('momentsCommentsPerDay', $event)"
        />
        <div v-else class="flex items-center gap-2.5">
          <NumberInput
            class="min-w-0 flex-1"
            :model-value="form.momentsCommentsPerDay"
            :min="0"
            :max="20"
            :disabled="form.momentsCommentsPerDay < 0"
            @update:model-value="
              setNumber('momentsCommentsPerDay', $event, 0, 20, MOMENT_AI_DEFAULTS.commentsPerDay)
            "
          />
          <label class="flex shrink-0 items-center gap-1.5 text-[12px] text-muted">
            <Switch
              size="sm"
              :model-value="form.momentsCommentsPerDay < 0"
              aria-label="评论无上限"
              @update:model-value="
                setQuotaUnlimited('momentsCommentsPerDay', $event, MOMENT_AI_DEFAULTS.commentsPerDay)
              "
            />
            无上限
          </label>
        </div>
      </Field>
      <Field label="每天点赞">
        <PresetSlider
          v-if="!advancedMode"
          compact
          unit="个"
          aria-label="每天点赞上限"
          :steps="PROACTIVE_CAP_STEPS.momentsLikesPerDay"
          :model-value="form.momentsLikesPerDay"
          @update:model-value="applyCap('momentsLikesPerDay', $event)"
        />
        <div v-else class="flex items-center gap-2.5">
          <NumberInput
            class="min-w-0 flex-1"
            :model-value="form.momentsLikesPerDay"
            :min="0"
            :max="20"
            :disabled="form.momentsLikesPerDay < 0"
            @update:model-value="setNumber('momentsLikesPerDay', $event, 0, 20, MOMENT_AI_DEFAULTS.likesPerDay)"
          />
          <label class="flex shrink-0 items-center gap-1.5 text-[12px] text-muted">
            <Switch
              size="sm"
              :model-value="form.momentsLikesPerDay < 0"
              aria-label="点赞无上限"
              @update:model-value="setQuotaUnlimited('momentsLikesPerDay', $event, MOMENT_AI_DEFAULTS.likesPerDay)"
            />
            无上限
          </label>
        </div>
      </Field>
    </div>

    <SettingRow
      class="mt-1 border-t border-line pt-3"
      label="允许角色在群里接话"
      description="被点名一定回；其他时候先按冷却与额度筛选再掷概率，最后由角色自己决定要不要插话。安静够久时也可能主动开个话题。"
    >
      <Switch
        :model-value="form.groupEnabled"
        aria-label="允许角色在群里接话"
        @update:model-value="
          (value) => {
            form.groupEnabled = value
            commit({ groupEnabled: value })
          }
        "
      />
    </SettingRow>

    <div
      v-if="form.groupEnabled"
      class="grid grid-cols-1 gap-3 border-t border-line pt-3 sm:grid-cols-2"
    >
      <Field label="每群每天最多插话">
        <PresetSlider
          v-if="!advancedMode"
          compact
          unit="条"
          aria-label="每群每天最多插话"
          :steps="PROACTIVE_CAP_STEPS.groupRepliesPerDay"
          :model-value="form.groupRepliesPerDay"
          @update:model-value="applyCap('groupRepliesPerDay', $event)"
        />
        <div v-else class="flex items-center gap-2.5">
          <NumberInput
            class="min-w-0 flex-1"
            :model-value="form.groupRepliesPerDay"
            :min="0"
            :max="50"
            :disabled="form.groupRepliesPerDay < 0"
            @update:model-value="
              setNumber('groupRepliesPerDay', $event, 0, 50, GROUP_AI_DEFAULTS.repliesPerDay)
            "
          />
          <label class="flex shrink-0 items-center gap-1.5 text-[12px] text-muted">
            <Switch
              size="sm"
              :model-value="form.groupRepliesPerDay < 0"
              aria-label="群接话无上限"
              @update:model-value="setGroupUnlimited"
            />
            无上限
          </label>
        </div>
      </Field>
      <Field label="每群每天主动开口">
        <PresetSlider
          v-if="!advancedMode"
          compact
          unit="次"
          aria-label="每群每天主动开口"
          :steps="PROACTIVE_CAP_STEPS.groupAutonomyPerDay"
          :model-value="form.groupAutonomyPerDay"
          @update:model-value="applyCap('groupAutonomyPerDay', $event)"
        />
        <div v-else class="flex items-center gap-2.5">
          <NumberInput
            class="min-w-0 flex-1"
            :model-value="form.groupAutonomyPerDay"
            :min="0"
            :max="10"
            :disabled="form.groupAutonomyPerDay < 0"
            @update:model-value="
              setNumber('groupAutonomyPerDay', $event, 0, 10, GROUP_AI_DEFAULTS.autonomyPerDay)
            "
          />
          <label class="flex shrink-0 items-center gap-1.5 text-[12px] text-muted">
            <Switch
              size="sm"
              :model-value="form.groupAutonomyPerDay < 0"
              aria-label="群主动开口无上限"
              @update:model-value="
                setQuotaUnlimited('groupAutonomyPerDay', $event, GROUP_AI_DEFAULTS.autonomyPerDay)
              "
            />
            无上限
          </label>
        </div>
      </Field>
      <Field label="每条消息最多接话角色" hint="角色排队接话，后面的角色能看到前面角色说的话">
        <PresetSlider
          v-if="!advancedMode"
          compact
          unit="个"
          aria-label="每条消息最多接话角色"
          :steps="PROACTIVE_CAP_STEPS.groupRepliesPerMessage"
          :model-value="form.groupRepliesPerMessage"
          @update:model-value="applyCap('groupRepliesPerMessage', $event)"
        />
        <NumberInput
          v-else
          :model-value="form.groupRepliesPerMessage"
          :min="1"
          :max="5"
          @update:model-value="
            setNumber('groupRepliesPerMessage', $event, 1, 5, GROUP_AI_DEFAULTS.repliesPerMessage)
          "
        />
      </Field>
      <Field label="接话概率" hint="「智能」表示交给模型自己判断">
        <PresetSlider
          v-if="!advancedMode"
          compact
          unit="%"
          aria-label="群接话概率"
          :steps="PROACTIVE_CAP_STEPS.groupReplyProbability"
          :model-value="form.groupReplyProbability ?? null"
          @update:model-value="applyCap('groupReplyProbability', $event)"
        />
        <NumberInput
          v-else
          :model-value="form.groupReplyProbability"
          :min="0"
          :max="100"
          allow-empty
          placeholder="智能"
          suffix="%"
          @update:model-value="setNullable('groupReplyProbability', $event, 100)"
        />
      </Field>
      <Field label="两次接话最少间隔" hint="「默认」使用 45 秒冷却">
        <PresetSlider
          v-if="!advancedMode"
          compact
          unit="分钟"
          aria-label="两次群接话最少间隔"
          :steps="PROACTIVE_CAP_STEPS.groupReplyCooldownMinutes"
          :model-value="form.groupReplyCooldownMinutes ?? null"
          @update:model-value="applyCap('groupReplyCooldownMinutes', $event)"
        />
        <NumberInput
          v-else
          :model-value="form.groupReplyCooldownMinutes"
          :min="0"
          :max="1440"
          allow-empty
          placeholder="默认 45 秒"
          suffix="分钟"
          @update:model-value="setNullable('groupReplyCooldownMinutes', $event, 1440)"
        />
      </Field>
    </div>

    <p class="mt-3 flex items-start gap-1.5 border-t border-line pt-3 text-[11px] leading-relaxed text-muted">
      <Icon name="sparkles" :size="12" class="mt-0.5 shrink-0 text-mention" />
      这些是默认值，角色可以在自己的设置里覆盖。基础模式直接拖进度条选档；
      想填精确数字、设成不限或关掉某个动作，打开右上角的高级模式。
    </p>

    <Button icon="users"
      v-if="followers < ai.userPersonas.length"
      class="mt-2"
      size="sm"
      block
      :disabled="saving"
      @click="confirmFollowAll = true"
    >
      让全部角色跟随全局
    </Button>

    <ConfirmDialog
      v-model:open="confirmFollowAll"
      title="让全部角色跟随全局？"
      :description="`${ai.userPersonas.length - followers} 个角色当前的单独配置会被忽略，改为使用这份全局设置。`"
      confirm-text="全部跟随"
      tone="primary"
      :loading="saving"
      @confirm="followAll"
    />
  </SettingsCard>
</template>
