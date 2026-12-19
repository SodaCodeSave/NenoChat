<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { worldApi, type WorldAppointment } from '@/api/world'

const props = defineProps<{ worldId: string; worldName: string }>()
const plan = ref<WorldAppointment | null>(null)
let request = 0
watch(() => props.worldId, async (id) => {
  const current = ++request
  plan.value = null
  if (!id) return
  try {
    const [appointments, clock] = await Promise.all([worldApi.appointments(id), worldApi.clock(id)])
    if (current !== request) return
    plan.value = appointments.appointments
      .filter((item) => item.status === 'confirmed' && !item.due && item.targetAt > clock.clock.worldNow &&
        (!item.invitedActorId || item.response === 'accepted'))
      .sort((a, b) => a.targetAt - b.targetAt)[0] ?? null
  } catch {
    if (current === request) plan.value = null
  }
}, { immediate: true })
const time = computed(() => {
  if (!plan.value) return ''
  try { return new Intl.DateTimeFormat('zh-CN', { timeZone: plan.value.tz, dateStyle: 'medium', timeStyle: 'short' }).format(plan.value.targetAt) }
  catch { return '' }
})
</script>

<template>
  <RouterLink v-if="plan" :to="`/world/${encodeURIComponent(worldId)}`" class="block rounded-xl bg-surface-2 px-3 py-3 text-left hover:bg-surface-3">
    <span class="block text-xs text-muted">{{ worldName }} · 近期计划</span>
    <span class="mt-1 block text-[13px] font-medium text-text-strong">{{ plan.title }}</span>
    <span class="mt-1 block text-xs text-muted">{{ time }} · 查看地图和计划 →</span>
  </RouterLink>
</template>
