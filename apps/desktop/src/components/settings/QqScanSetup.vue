<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { API_PREFIX } from '@nenochat/shared'
import { http } from '@/api/http'
import { isTauri } from '@/platform/device'
import Icon from '@/components/ui/Icon.vue'
import Alert from '@/components/ui/form/Alert.vue'
import Button from '@/components/ui/form/Button.vue'

withDefaults(defineProps<{ disabled: boolean; hideTrigger?: boolean }>(), { hideTrigger: false })
const emit = defineEmits<{ authorized: [id: string] }>()

interface Scan {
  id: string
  status: 'starting' | 'waiting' | 'authorized' | 'expired' | 'cancelled' | 'failed'
  expiresAt: number
  authorizeUrl: string | null
  qrPng: string | null
  connectionId: string | null
}

const endpoint = API_PREFIX + '/im/qq-scans'
const scan = ref<Scan | null>(null)
const busy = ref(false)
const error = ref('')
const pending = computed(() => scan.value?.status === 'starting' || scan.value?.status === 'waiting')
let timer: ReturnType<typeof setTimeout> | undefined
let generation = 0
let disposed = false

function update(value: Scan) {
  scan.value = value
  if (value.status === 'authorized' && value.connectionId) emit('authorized', value.connectionId)
  else if (pending.value) schedulePoll()
}

function schedulePoll() {
  clearTimeout(timer)
  const current = generation
  const id = scan.value?.id
  if (!id || disposed) return
  timer = setTimeout(async () => {
    try {
      const value = await http.get<Scan>(`${endpoint}/${id}`)
      if (current === generation && !disposed) {
        error.value = ''
        update(value)
      }
    } catch {
      if (current === generation && !disposed) {
        if (scan.value && Date.now() >= scan.value.expiresAt) {
          scan.value = { ...scan.value, status: 'expired', authorizeUrl: null, qrPng: null }
        } else {
          error.value = '扫码状态暂时无法读取，正在重试。'
          schedulePoll()
        }
      }
    }
  }, 1600)
}

async function start() {
  generation++
  clearTimeout(timer)
  busy.value = true
  error.value = ''
  try {
    const value = await http.post<Scan>(endpoint, {})
    if (!disposed) update(value)
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '无法开始扫码'
  } finally {
    busy.value = false
  }
}

async function cancel() {
  if (!scan.value) return
  generation++
  clearTimeout(timer)
  busy.value = true
  error.value = ''
  try {
    const value = await http.delete<Scan>(`${endpoint}/${scan.value.id}`)
    if (!disposed) update(value)
  } catch {
    error.value = '未能取消扫码，正在确认状态。'
    schedulePoll()
  } finally {
    busy.value = false
  }
}

async function openOnDevice(event: MouseEvent) {
  if (!isTauri()) return
  event.preventDefault()
  const url = scan.value?.authorizeUrl
  if (!url) return
  try {
    const { openUrl } = await import('@tauri-apps/plugin-opener')
    await openUrl(url)
  } catch {
    error.value = '无法打开系统浏览器，请用手机 QQ 扫码。'
  }
}

onBeforeUnmount(() => {
  disposed = true
  clearTimeout(timer)
})

defineExpose({ start, pending, busy })
</script>

<template>
  <div class="space-y-3">
    <div v-if="!hideTrigger" class="flex flex-wrap items-center gap-2">
      <Button v-if="!pending" icon="plus" size="sm" :disabled="disabled || busy" @click="start">
        手机 QQ 扫码添加
      </Button>
    </div>

    <Alert v-if="error" tone="danger">{{ error }}</Alert>

    <div v-if="scan && pending" class="animate-rise-in space-y-3 rounded-lg border border-line bg-surface p-3">
      <Alert v-if="scan.status === 'starting'">正在向腾讯申请授权二维码…</Alert>
      <template v-else>
        <img v-if="scan.qrPng" :src="scan.qrPng" alt="腾讯 QQ 机器人扫码授权二维码"
          width="256" height="256" class="animate-rise-in mx-auto h-auto max-w-full rounded-lg bg-white" />
        <p class="text-[12px] leading-relaxed text-muted">
          请用手机 QQ 扫码并在腾讯页面确认。授权后可以选择 AI 私聊，再单独验证主人身份。
        </p>
        <a v-if="scan.authorizeUrl" :href="scan.authorizeUrl" target="_blank" rel="noopener noreferrer"
          class="inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline" @click="openOnDevice">
          在此设备打开腾讯授权页
          <Icon name="openExternal" :size="12" />
        </a>
      </template>
      <div class="flex items-center gap-2 border-t border-line pt-3">
        <Button icon="close" size="sm" variant="ghost" :disabled="busy" @click="cancel">取消扫码</Button>
      </div>
    </div>

    <Alert v-else-if="scan?.status === 'expired'">二维码已过期，可以重新扫码。</Alert>
    <Alert v-else-if="scan?.status === 'failed'" tone="danger">
      扫码未完成。请检查该机器人是否已添加，也可以手动填写 AppID 和 AppSecret。
    </Alert>
  </div>
</template>
