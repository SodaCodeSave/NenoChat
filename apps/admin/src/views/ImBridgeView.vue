<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { request } from '@/api/http'
import Alert from '@/components/ui/form/Alert.vue'
import Button from '@/components/ui/form/Button.vue'
import Switch from '@/components/ui/form/Switch.vue'

const enabled = ref<boolean | null>(null)
const busy = ref(false)
const error = ref('')
const notice = ref('')

async function load() {
  busy.value = true
  error.value = ''
  try {
    enabled.value = (await request<{ enabled: boolean }>('/admin/settings/im')).enabled
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '读取设置失败'
  } finally {
    busy.value = false
  }
}

async function save(value: boolean) {
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const result = await request<{ enabled: boolean }>('/admin/settings/im', {
      method: 'PATCH', body: { enabled: value },
    })
    enabled.value = result.enabled
    notice.value = result.enabled ? '外部 IM 已开启' : '外部 IM 已关闭'
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '保存设置失败'
  } finally {
    busy.value = false
  }
}

onMounted(load)
</script>

<template>
  <section class="mx-auto max-w-3xl space-y-4 p-6">
    <h1 class="text-lg font-semibold">外部 IM 接入</h1>
    <Alert v-if="error" tone="danger">{{ error }}</Alert>
    <Alert v-if="notice" tone="success">{{ notice }}</Alert>
    <div v-if="enabled !== null" class="flex items-center justify-between gap-4 rounded-xl border border-line p-4">
      <div class="space-y-1">
        <label for="im-enabled" class="font-medium">允许外部 IM</label>
        <p class="text-sm text-muted">用户在 NenoChat 设置中配置各自的机器人，由此服务器接收消息并回复。</p>
      </div>
      <Switch id="im-enabled" :model-value="enabled" :disabled="busy" @update:model-value="save" />
    </div>
    <Button v-else-if="!busy" @click="load">重新读取</Button>
    <p v-else class="text-sm text-muted">正在读取设置…</p>
  </section>
</template>
