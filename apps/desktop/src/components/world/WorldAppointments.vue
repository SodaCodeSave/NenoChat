<script setup lang="ts">
import { ref, watch } from 'vue'
import { worldApi, type WorldAppointment } from '@/api/world'
const props = defineProps<{ worldId: string; actors: Array<{ id: string; name: string }> }>()
const items = ref<WorldAppointment[]>([])
const title = ref('')
const hhmm = ref('')
const invitedActorId = ref('')
const error = ref('')
const busy = ref(false)
async function load() {
  const id = props.worldId
  try { const result = await worldApi.appointments(id); if (id === props.worldId) items.value = result.appointments }
  catch { if (id === props.worldId) error.value = '无法读取个人计划' }
}
async function act(fn: () => Promise<unknown>) {
  busy.value = true; error.value = ''
  try { await fn(); await load() } catch { error.value = '操作失败，请重试' } finally { busy.value = false }
}
async function create() {
  await act(async () => { await worldApi.createAppointment(props.worldId, { title: title.value, hhmm: hhmm.value, invitedActorId: invitedActorId.value || undefined }); title.value = ''; hhmm.value = '' })
}
watch(() => props.worldId, () => { items.value = []; void load() }, { immediate: true })
</script>
<template>
  <details class="mb-3 rounded-lg bg-surface-2 p-3 text-sm" @toggle="load">
    <summary class="cursor-pointer font-semibold">个人计划</summary>
    <p class="mt-2 text-xs text-muted">可选择邀请角色；确认后角色可在聊天中回应，不会自动移动。</p>
    <form class="mt-2 flex flex-wrap gap-2" @submit.prevent="create">
      <input v-model="title" required maxlength="120" aria-label="计划内容" placeholder="计划内容" class="min-w-0 flex-1 rounded bg-surface p-2" />
      <input v-model="hhmm" required type="time" aria-label="世界时间" class="rounded bg-surface p-2" />
      <select v-model="invitedActorId" aria-label="邀请角色" class="rounded bg-surface p-2"><option value="">个人计划</option><option v-for="actor in actors" :key="actor.id" :value="actor.id">{{ actor.name }}</option></select>
      <button :disabled="busy" class="rounded bg-surface-3 px-2">添加</button>
    </form>
    <p v-if="error" role="alert" class="mt-2 text-xs">{{ error }}</p>
    <ul class="mt-2 space-y-2">
      <li v-for="item in items" :key="item.id" class="flex flex-wrap items-center gap-2 text-xs">
        <span class="flex-1">{{ item.title }} · {{ new Intl.DateTimeFormat('zh-CN', { timeZone: item.tz, dateStyle: 'short', timeStyle: 'short' }).format(item.targetAt) }} · {{ item.status === 'draft' ? '待本人确认' : item.response ? ({ pending: '等待角色回应', accepted: item.due ? '已接受 · 已到时间' : '已接受', declined: '已拒绝' }[item.response ?? 'pending']) : item.due ? '已到时间' : '已计划' }}</span>
        <button v-if="item.status === 'draft'" :disabled="busy" @click="act(() => worldApi.appointmentAction(worldId, item.id, 'confirm'))">{{ item.invitedActorId ? '确认并发送' : '本人确认' }}</button>
        <button :disabled="busy" @click="act(() => worldApi.appointmentAction(worldId, item.id, 'cancel'))">取消</button>
      </li>
    </ul>
  </details>
</template>
