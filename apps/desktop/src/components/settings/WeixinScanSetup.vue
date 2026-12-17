<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { API_PREFIX } from '@nenochat/shared'
import { http } from '@/api/http'
import Alert from '@/components/ui/form/Alert.vue'
import Button from '@/components/ui/form/Button.vue'
import TextInput from '@/components/ui/form/TextInput.vue'

withDefaults(defineProps<{ disabled: boolean; hideTrigger?: boolean }>(), { hideTrigger: false })
const emit = defineEmits<{ authorized: [id: string] }>()

interface Scan {
  id: string
  status: 'starting' | 'waiting' | 'scaned' | 'need_verifycode' | 'authorized' | 'expired' | 'cancelled' | 'failed'
  expiresAt: number
  authorizeUrl: string | null
  qrPng: string | null
  connectionId: string | null
}

const endpoint = API_PREFIX + '/im/weixin-scans'
const scan = ref<Scan | null>(null)
const busy = ref(false)
const error = ref('')
const verifyCode = ref('')
const pending = computed(() => scan.value !== null
  && ['starting', 'waiting', 'scaned', 'need_verifycode'].includes(scan.value.status))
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
  verifyCode.value = ''
  try {
    const value = await http.post<Scan>(endpoint, {})
    if (!disposed) update(value)
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '无法开始扫码'
  } finally {
    busy.value = false
  }
}

async function submitVerifyCode() {
  if (!scan.value || !verifyCode.value.trim()) return
  generation++
  clearTimeout(timer)
  busy.value = true
  error.value = ''
  try {
    const value = await http.post<Scan>(`${endpoint}/${scan.value.id}/verify-code`, { code: verifyCode.value.trim() })
    verifyCode.value = ''
    if (!disposed) update(value)
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '验证码提交失败'
    schedulePoll()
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
        微信扫码添加
      </Button>
    </div>

    <Alert v-if="error" tone="danger">{{ error }}</Alert>

    <div v-if="scan && pending" class="animate-rise-in space-y-3 rounded-lg border border-line bg-surface p-3">
      <Alert v-if="scan.status === 'starting'">正在获取微信登录二维码…</Alert>
      <template v-else>
        <img v-if="scan.qrPng" :src="scan.qrPng" alt="微信 ClawBot 扫码登录二维码"
          width="256" height="256" class="animate-rise-in mx-auto h-auto max-w-full rounded-lg bg-white" />
        <p class="text-[12px] leading-relaxed text-muted">
          请用手机微信扫码，并在手机微信中确认连接。添加后还需选择 AI 私聊、启用并完成主人配对。
        </p>
        <Alert v-if="scan.status === 'scaned'">已扫码，请在手机微信中确认。</Alert>
        <form v-if="scan.status === 'need_verifycode'" class="animate-rise-in space-y-2" @submit.prevent="submitVerifyCode">
          <p class="text-[12px] leading-relaxed text-muted">请输入手机微信显示的数字验证码。</p>
          <div class="flex flex-wrap items-center gap-2">
            <TextInput id="im-weixin-verify-code" v-model="verifyCode" inputmode="numeric" :maxlength="16"
              placeholder="手机微信显示的数字" aria-label="微信验证码" />
            <Button icon="check" size="sm" variant="primary" type="submit" :disabled="busy || !verifyCode.trim()">
              提交验证码
            </Button>
          </div>
        </form>
      </template>
      <div class="flex items-center gap-2 border-t border-line pt-3">
        <Button icon="close" size="sm" variant="ghost" :disabled="busy" @click="cancel">取消扫码</Button>
      </div>
    </div>

    <Alert v-else-if="scan?.status === 'expired'">二维码已过期，可以重新扫码。</Alert>
    <Alert v-else-if="scan?.status === 'failed'" tone="danger">
      扫码未完成。请确认已用手机微信扫码并同意连接，再重新尝试。
    </Alert>
  </div>
</template>
