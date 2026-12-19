<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ApiError } from '@/api/http'
import { worldApi, type WorldClockSnapshot } from '@/api/world'
import Icon from '@/components/ui/Icon.vue'
import Button from '@/components/ui/form/Button.vue'
import Dialog from '@/components/ui/form/Dialog.vue'
import Select from '@/components/ui/form/Select.vue'
import TextInput from '@/components/ui/form/TextInput.vue'

const props = defineProps<{ worldId: string; fallbackTime: string }>()
const emit = defineEmits<{ changed: [] }>()

const rates = [0, 0.25, 0.5, 1, 2, 4, 8, 16] as const
const presets = [
  { time: '06:00', label: '清晨' },
  { time: '12:00', label: '中午' },
  { time: '18:00', label: '傍晚' },
  { time: '00:00', label: '午夜' },
] as const
const rateOptions = rates.map((rate) => ({ value: rate, label: rate === 0 ? '暂停' : rate + '×' }))

const open = ref(false)
const clock = ref<WorldClockSnapshot | null>(null)
const readState = ref<'loading' | 'ready' | 'unsupported' | 'error'>('loading')
const pending = ref<'mode' | 'rate' | 'jump' | null>(null)
const error = ref('')
const unconfirmed = ref(false)
const controlsDisabled = computed(() => !!pending.value || unconfirmed.value)
const target = ref('')
const rateDraft = ref(1)
watch(clock, (next) => { if (next) rateDraft.value = next.rate })
const receipt = ref('')
const tick = ref(0)
let scope = 0
let readVersion = 0
let interval: ReturnType<typeof setInterval> | undefined

function updateTick(): void {
  tick.value = performance.now()
}
const loadedAt = ref(0)

function accept(snapshot: WorldClockSnapshot): void {
  loadedAt.value = performance.now()
  updateTick()
  clock.value = snapshot
  readState.value = 'ready'
  unconfirmed.value = false
}

const formatter = computed(() => {
  if (!clock.value) return null
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: clock.value.tz,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
  } catch {
    return null
  }
})
const worldTimestamp = computed(() => {
  const snapshot = clock.value
  if (!snapshot) return null
  const elapsed = Math.max(0, tick.value - loadedAt.value)
  return snapshot.worldNow + elapsed * (snapshot.mode === 'real' ? 1 : snapshot.rate)
})
const dayFormatter = computed(() => {
  if (!clock.value) return null
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: clock.value.tz,
      month: 'long',
      day: 'numeric',
    })
  } catch {
    return null
  }
})
const hhmm = computed(() => !clock.value ? props.fallbackTime
  : formatter.value && worldTimestamp.value !== null ? formatter.value.format(worldTimestamp.value) : clock.value.hhmm)
const worldDay = computed(() => dayFormatter.value && worldTimestamp.value !== null
  ? dayFormatter.value.format(worldTimestamp.value) : clock.value?.dayKey)
const modeText = computed(() => !clock.value ? '' : clock.value.mode === 'real'
  ? '现实'
  : clock.value.rate === 0 ? '暂停' : clock.value.rate === 1 ? '虚拟' : String(clock.value.rate) + '×')
const validTarget = computed(() => /^([01]\d|2[0-3]):[0-5]\d$/.test(target.value))
const canJump = computed(() => validTarget.value && target.value !== hhmm.value)
const forecast = ref<{ target: { dayKey: string; hhmm: string; tz: string }; changes: string[]; omitted: number } | null>(null)
const forecastState = ref<'idle' | 'loading' | 'error' | 'ready'>('idle')
let forecastVersion = 0
watch([() => props.worldId, target, open, () => clock.value?.mode, pending], async ([worldId, time, visible, mode, writing]) => {
  const version = ++forecastVersion
  forecast.value = null
  forecastState.value = 'idle'
  if (!visible || mode !== 'virtual' || writing || !validTarget.value || !worldId) return
  forecastState.value = 'loading'
  try {
    const result = await worldApi.previewClock(worldId, time)
    if (version !== forecastVersion) return
    forecast.value = result.preview
    forecastState.value = 'ready'
  } catch {
    if (version === forecastVersion) forecastState.value = 'error'
  }
}, { flush: 'sync' })
const preview = computed(() => {
  if (!validTarget.value) return '选择目标时间，只会向前跳时。'
  if (!canJump.value) return '已经是这个时间，不用跳时。'
  if (forecastState.value === 'loading') return '正在读取跳时预告…'
  if (forecastState.value === 'error') return '暂时无法读取跳时预告，仍可跳时。'
  if (!forecast.value) return ''
  const f = forecast.value
  return `将前进到 ${f.target.dayKey} ${f.target.hhmm}（${f.target.tz}）。` +
    (f.changes.length ? f.changes.join('；') + (f.omitted ? `；另有 ${f.omitted} 项` : '') : '这段时间没有营业或排班变化。')
})

function apiError(e: unknown, fallback: string): string {
  return e instanceof ApiError && e.status < 500 && e.status !== 404
    ? e.message || fallback
    : fallback
}

async function load(): Promise<void> {
  if (!props.worldId || pending.value) return
  const worldId = props.worldId
  const scopeAtStart = scope
  const version = ++readVersion
  if (!clock.value) readState.value = 'loading'
  error.value = ''
  try {
    const { clock: snapshot } = await worldApi.clock(worldId)
    if (scopeAtStart !== scope || version !== readVersion || pending.value) return
    const previous = clock.value
    const expectedTime = previous
      ? previous.worldNow + (snapshot.serverNow - previous.serverNow) * previous.rate
      : snapshot.worldNow
    const recoveredWrite = unconfirmed.value && previous && (
      previous.mode !== snapshot.mode || previous.rate !== snapshot.rate ||
      Math.abs(snapshot.worldNow - expectedTime) > 1_000
    )
    accept(snapshot)
    if (recoveredWrite) emit('changed')
  } catch (e) {
    if (scopeAtStart !== scope || version !== readVersion || pending.value) return
    if (e instanceof ApiError && (e.status === 404 || e.status === 405 || e.status === 501)) {
      clock.value = null
      readState.value = 'unsupported'
    } else {
      if (!clock.value) readState.value = 'error'
      error.value = apiError(e, '读取时间失败，请重试。')
    }
  }
}

watch(() => props.worldId, () => {
  scope++
  open.value = false
  pending.value = null
  clock.value = null
  target.value = ''
  error.value = ''
  unconfirmed.value = false
  receipt.value = ''
  void load()
}, { immediate: true })

function onFocus(): void {
  updateTick()
  if (document.visibilityState !== 'hidden' && readState.value !== 'loading') void load()
}

onMounted(() => {
  updateTick()
  interval = setInterval(updateTick, 1_000)
  window.addEventListener('focus', onFocus)
})
onBeforeUnmount(() => {
  scope++
  forecastVersion++
  if (interval !== undefined) clearInterval(interval)
  window.removeEventListener('focus', onFocus)
})

function show(): void {
  open.value = true
  target.value = ''
  receipt.value = ''
  if (readState.value !== 'loading') void load()
}

async function write(
  kind: NonNullable<typeof pending.value>,
  perform: (worldId: string) => Promise<{ clock: WorldClockSnapshot }>,
): Promise<void> {
  if (controlsDisabled.value || !clock.value || !props.worldId) return
  const worldId = props.worldId
  const scopeAtStart = scope
  pending.value = kind
  readVersion++
  error.value = ''
  receipt.value = ''
  try {
    const { clock: snapshot } = await perform(worldId)
    if (scopeAtStart !== scope) return
    accept(snapshot)
    if (kind === 'jump') {
      receipt.value = '已前进到 ' + snapshot.hhmm
      target.value = ''
    }
    emit('changed')
  } catch (e) {
    if (scopeAtStart === scope) {
      // 网络中断时服务端可能已经跳时；不让重复点选把世界再推一天。
      unconfirmed.value = !(e instanceof ApiError) || e.status >= 500 || e.status === 408
      error.value = unconfirmed.value ? '未确认时间是否已更改，请重新读取。' : apiError(e, '无法更改时间。')
    }
  } finally {
    if (scopeAtStart === scope) pending.value = null
  }
}

function chooseMode(mode: WorldClockSnapshot['mode']): void {
  if (clock.value?.mode === mode) return
  void write('mode', (id) => worldApi.updateClock(id, { mode }))
}
function chooseRate(value: string | number | null): void {
  const rate = Number(value)
  // 受控选择框始终显示已确认的倍率；失败不把选择伪装成已经生效。
  if (clock.value?.mode !== 'virtual' || clock.value.rate === rate ||
      !rates.some((allowed) => allowed === rate)) return
  rateDraft.value = clock.value.rate
  void write('rate', (id) => worldApi.updateClock(id, { rate }))
}
function jump(): void {
  const time = target.value
  updateTick()
  if (clock.value?.mode !== 'virtual' || !canJump.value) return
  void write('jump', (id) => worldApi.jumpClock(id, { hhmm: time }))
}
</script>

<template>
  <button
    type="button"
    class="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium text-muted
      transition-colors hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent/30"
    aria-label="世界时间设置"
    aria-haspopup="dialog"
    :aria-description="hhmm"
    :aria-expanded="open"
    title="世界时间设置"
    @click="show"
  >
    <Icon name="clock" :size="16" />
    <span v-if="hhmm" class="tabular-nums" data-world-clock-time>{{ hhmm }}</span>
    <span v-if="modeText" class="hidden sm:inline">{{ modeText }}</span>
  </button>

  <Dialog v-model:open="open" title="世界时间" width="sm" :dismissible="!pending">
    <div v-if="readState === 'unsupported'" class="text-[13px] text-muted" role="status">
      当前服务端不支持时间设置，请更新服务端。世界时间不受影响。
    </div>
    <div v-else-if="readState === 'loading'" class="text-[13px] text-muted" role="status">
      正在读取世界时间…
    </div>
    <div v-else-if="clock" class="max-h-[56dvh] space-y-3 overflow-y-auto">
      <div class="flex items-baseline gap-3">
        <span class="text-[28px] font-semibold tabular-nums text-text-strong">{{ hhmm }}</span>
        <span class="min-w-0 text-[12px] text-muted">
          {{ worldDay }} <span class="break-words">{{ clock.tz }}</span>
        </span>
      </div>
      <fieldset :disabled="controlsDisabled" class="grid grid-cols-2 gap-2">
        <legend class="mb-2 text-[13px] font-medium text-text-strong">时间模式</legend>
        <Button icon="clock" :variant="clock.mode === 'real' ? 'secondary' : 'ghost'"
          :aria-pressed="clock.mode === 'real'" :loading="pending === 'mode' && clock.mode !== 'real'"
          @click="chooseMode('real')">现实时间</Button>
        <Button icon="sparkles" :variant="clock.mode === 'virtual' ? 'secondary' : 'ghost'"
          :aria-pressed="clock.mode === 'virtual'" :loading="pending === 'mode' && clock.mode !== 'virtual'"
          @click="chooseMode('virtual')">虚拟时间</Button>
      </fieldset>
      <p v-if="clock.mode === 'real'" class="text-[12px] text-muted">按世界时区同步现实时间。切到虚拟时间后可以调速和跳时。</p>
      <template v-else>
        <div class="flex items-center justify-between gap-3">
          <span class="text-[13px] font-medium text-text-strong">流速</span>
          <Select
            id="neno-world-clock-rate"
            aria-label="流速"
            v-model="rateDraft"
            :options="rateOptions"
            size="sm"
            :disabled="controlsDisabled"
            @update:model-value="chooseRate"
          />
        </div>
        <fieldset :disabled="controlsDisabled" class="space-y-2 border-t border-line pt-2">
          <legend class="text-[13px] font-medium text-text-strong">跳到指定时间</legend>
          <div class="grid grid-cols-4 gap-1">
            <Button v-for="preset in presets" :key="preset.time" icon="clock" size="sm"
              :variant="target === preset.time ? 'secondary' : 'ghost'"
              :aria-pressed="target === preset.time" :title="preset.time"
              @click="(target = preset.time, receipt = '')">{{ preset.label }}</Button>
          </div>
          <TextInput
            id="neno-world-clock-target"
            v-model="target"
            type="time"
            step="60"
            aria-label="目标时间"
            class="w-full"
            @input="receipt = ''"
            @keydown.enter.prevent="jump"
          />
          <p class="text-[12px] text-muted" aria-live="polite">{{ receipt || preview }}</p>
        </fieldset>
      </template>
    </div>

    <p v-if="error" role="alert" class="mt-2 text-[13px] text-danger">{{ error }}</p>
    <template #footer>
      <Button v-if="readState === 'error' || unconfirmed" icon="refresh" @click="load">重新读取</Button>
      <Button icon="close" variant="ghost" :disabled="!!pending" @click="open = false">关闭</Button>
      <Button v-if="clock?.mode === 'virtual'" icon="check" variant="primary" :disabled="!canJump || controlsDisabled"
        :loading="pending === 'jump'" @click="jump">跳到此时</Button>
    </template>
  </Dialog>
</template>
