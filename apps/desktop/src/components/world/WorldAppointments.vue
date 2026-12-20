<script setup lang="ts">
import { worldActionError } from './world-action-error'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { worldApi, type WorldAppointment } from '@/api/world'
import { ApiError } from '@/api/http'
import TextInput from '@/components/ui/form/TextInput.vue'
import Select from '@/components/ui/form/Select.vue'
import Button from '@/components/ui/form/Button.vue'
import AppointmentPreview from './AppointmentPreview.vue'
const props = defineProps<{ worldId: string; actors: Array<{ id: string; name: string }> }>()
const items = ref<WorldAppointment[]>([])
const title = ref('')
const hhmm = ref('')
const invitedActorId = ref('')
const error = ref('')
const busy = ref(false)
const editingId = ref('')
const editTime = ref('')
type Preview = { worldId: string; hhmm: string; expectedTargetAt?: number }
const createPreview = ref<Preview | null>(null)
const editPreview = ref<Preview | null>(null)
const previewVersion = ref(0)
const matching = (preview: Preview | null, time: string) => preview?.worldId === props.worldId && preview.hhmm === time
const createReady = computed(() => matching(createPreview.value, hhmm.value))
const editReady = computed(() => matching(editPreview.value, editTime.value))
const activeItems = computed(() => items.value.filter(item => !item.completed))
const archivedItems = computed(() => items.value.filter(item => item.completed))
const dueCount = computed(() => items.value.filter((item) => item.due).length)
const actorOptions = computed(() => props.actors.map((actor) => ({ value: actor.id, label: actor.name })))
let poll: ReturnType<typeof setInterval> | undefined
let latestRequest = 0
async function load() {
  const id = props.worldId
  const request = ++latestRequest
  try {
    const result = await worldApi.appointments(id)
    if (id === props.worldId && request === latestRequest) items.value = result.appointments
  } catch {
    if (id === props.worldId && request === latestRequest) error.value = '无法读取个人计划'
  }
}
async function act(fn: () => Promise<unknown>) {
  if (busy.value) return
  busy.value = true; error.value = ''
  const id = props.worldId
  try { await fn(); if (id === props.worldId) await load() } catch (e) {
    if (id !== props.worldId) return
    error.value = worldActionError(e)
    if (e instanceof ApiError && e.status === 409) {
      if (e.message === '世界时间已变化，请重新预览后再保存') error.value = '世界时间已变化，请核对新预览后再保存。'
      createPreview.value = null; editPreview.value = null; previewVersion.value++
    }
  } finally { busy.value = false }
}
async function create() {
  if (!createReady.value) return
  const id = props.worldId
  const expectedTargetAt = createPreview.value?.expectedTargetAt
  await act(async () => {
    await worldApi.createAppointment(id, { title: title.value, hhmm: hhmm.value, invitedActorId: invitedActorId.value || undefined, expectedTargetAt })
    if (id === props.worldId) { title.value = ''; hhmm.value = '' }
  })
}
async function reschedule(appointmentId: string) {
  if (!editReady.value || editingId.value !== appointmentId) return
  const id = props.worldId
  const expectedTargetAt = editPreview.value?.expectedTargetAt
  await act(async () => {
    await worldApi.rescheduleAppointment(id, appointmentId, editTime.value, expectedTargetAt)
    if (id === props.worldId && editingId.value === appointmentId) editingId.value = ''
  })
}
watch(() => props.worldId, () => {
  items.value = []; error.value = ''; invitedActorId.value = ''; title.value = ''; hhmm.value = ''; editingId.value = ''; editTime.value = ''; createPreview.value = null; editPreview.value = null
  void load()
}, { immediate: true })
onMounted(() => {
  poll = setInterval(() => {
    if (!busy.value && document.visibilityState !== 'hidden' && items.value.some((item) => item.status === 'confirmed' && !item.completed && !item.due && !item.expired && item.response !== 'declined')) {
      void load()
    }
  }, 15_000)
})
onUnmounted(() => {
  latestRequest += 1
  if (poll !== undefined) clearInterval(poll)
})
</script>
<template>
  <details class="world-info-block text-[13px]" @toggle="load">
    <summary class="cursor-pointer font-medium text-text-strong">
      个人计划 <span v-if="dueCount" role="status" class="ml-1 text-[12px] text-accent">{{ dueCount }} 项已到时间</span>
    </summary>
    <p class="mt-2 text-[12px] text-muted">邀请的角色会在聊天中回应，不会自动移动。</p>
    <form class="mt-1.5 flex flex-wrap gap-1.5" @submit.prevent="create">
      <TextInput v-model="title" required :maxlength="120" aria-label="计划内容" placeholder="计划内容" size="sm" class="min-w-0 flex-1" />
      <TextInput v-model="hhmm" required type="time" aria-label="世界时间" size="sm" class="w-24" />
      <Select v-model="invitedActorId" :options="actorOptions" placeholder="个人计划" size="sm" class="w-28" aria-label="邀请角色" />
      <Button icon="plus" type="submit" size="sm" variant="secondary" :disabled="busy || !createReady">添加</Button>
    </form>
    <AppointmentPreview :world-id="worldId" :hhmm="hhmm" :revision="previewVersion" @ready="createPreview = $event" />
    <p v-if="error" role="alert" class="mt-2 text-[12px] text-danger">{{ error }}</p>
    <ul class="mt-1.5 flex flex-col gap-1">
      <li v-for="item in activeItems" :key="item.id" class="flex flex-wrap items-center gap-2 text-[12px]">
        <span class="flex-1">{{ item.title }} · {{ new Intl.DateTimeFormat('zh-CN', { timeZone: item.tz, dateStyle: 'short', timeStyle: 'short' }).format(item.targetAt) }} · {{ item.expired ? '邀请已过期，请修改时间后重新确认' : item.status === 'draft' ? '待本人确认' : item.response ? ({ pending: '等待角色回应', accepted: item.due ? '已接受 · 已到时间' : '已接受', declined: '已拒绝' }[item.response ?? 'pending']) : item.due ? '已到时间' : '已计划' }}</span>
        <form v-if="editingId === item.id" class="flex gap-2" @submit.prevent="reschedule(item.id)">
          <TextInput v-model="editTime" type="time" required aria-label="修改世界时间" size="sm" class="w-24" />
          <AppointmentPreview :key="item.id" :world-id="worldId" :hhmm="editTime" :revision="previewVersion" @ready="editPreview = $event" />
          <button :disabled="busy || !editReady" class="press rounded-lg bg-surface-3 px-2 py-1 text-[12px] text-text disabled:opacity-40">保存</button><button type="button" class="press rounded-lg px-2 py-1 text-[12px] text-muted" @click="editingId = ''">取消修改</button>
        </form>
        <button v-else :disabled="busy" class="press rounded-lg bg-surface-3 px-2 py-1 text-[12px] text-text disabled:opacity-40" @click="editPreview = null; editingId = item.id; editTime = new Intl.DateTimeFormat('en-GB', { timeZone: item.tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(item.targetAt)">修改时间</button>
        <button v-if="item.status === 'draft'" :disabled="busy" class="press rounded-lg bg-accent-soft px-2 py-1 text-[12px] text-accent disabled:opacity-40" @click="act(() => worldApi.appointmentAction(worldId, item.id, 'confirm'))">{{ item.invitedActorId ? '确认并发送' : '本人确认' }}</button>
        <button v-if="item.completed === false && item.status === 'confirmed' && (!item.response || item.response === 'accepted')" :disabled="busy" class="press rounded-lg px-2 py-1 text-[12px] text-accent" @click="act(() => worldApi.appointmentAction(worldId, item.id, 'complete'))">完成</button>
        <button :disabled="busy" class="press rounded-lg px-2 py-1 text-[12px] text-muted disabled:opacity-40" @click="act(() => worldApi.appointmentAction(worldId, item.id, 'cancel'))">取消</button>
      </li>
    </ul>
    <details v-if="archivedItems.length" class="mt-2 text-[12px] text-muted">
      <summary>已完成（{{ archivedItems.length }}）</summary>
      <ul><li v-for="item in archivedItems" :key="item.id">{{ item.title }} · {{ new Intl.DateTimeFormat('zh-CN', { timeZone: item.tz, dateStyle: 'short', timeStyle: 'short' }).format(item.targetAt) }}</li></ul>
    </details>
  </details>
</template>
