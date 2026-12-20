<script setup lang="ts">
import { ref, watch } from 'vue'
import { worldApi } from '@/api/world'
import { ApiError } from '@/api/http'
const props = defineProps<{ worldId: string; hhmm: string; revision: number }>()
const emit = defineEmits<{ ready: [value: { worldId: string; hhmm: string; expectedTargetAt?: number } | null] }>()
const text = ref('')
const retry = ref(0)
const canRetry = ref(false)
let request = 0
watch(() => [props.worldId, props.hhmm, props.revision, retry.value] as const, async ([worldId, hhmm]) => {
  const current = ++request
  emit('ready', null); text.value = ''; canRetry.value = false
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) return
  try {
    const result = await worldApi.previewAppointment(worldId, hhmm)
    if (current !== request) return
    const format = new Intl.DateTimeFormat('zh-CN', { timeZone: result.tz, dateStyle: 'medium', timeStyle: 'short' })
    text.value = `预计世界日期：${format.format(result.targetAt)}（${result.tz}）`
    emit('ready', { worldId, hhmm, expectedTargetAt: result.targetAt })
  } catch (error) {
    if (current !== request) return
    if (error instanceof ApiError && error.status === 404) {
      text.value = '当前服务端未提供日期预览，仍可尝试保存。'
      emit('ready', { worldId, hhmm })
    } else {
      text.value = '无法预览世界时间。'
      canRetry.value = true
    }
  }
}, { immediate: true })
</script>
<template><p v-if="text" role="status" class="text-[12px] text-muted">{{ text }} <button v-if="canRetry" type="button" class="text-accent" @click="retry++">重新预览</button></p></template>
