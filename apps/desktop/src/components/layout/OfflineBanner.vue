<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import Icon from '@/components/ui/Icon.vue'
import { useAuthStore } from '@/stores/auth'
import { useRecoveryStore } from '@/stores/recovery'

const auth = useAuthStore()
const recovery = useRecoveryStore()
const router = useRouter()

const visible = computed(() => auth.isOffline)
const retrying = ref(false)

const detail = computed(() => {
  const reason = recovery.lastError ?? auth.restoreError
  return reason ? `只能查看本地历史消息 · ${reason}` : '只能查看本地历史消息，发送已暂停'
})

async function retry(): Promise<void> {
  if (retrying.value) return
  retrying.value = true
  try {
    await recovery.retryNow()
  } finally {
    retrying.value = false
  }
}

function goLogin(): void {
  auth.leaveOffline()
  void router.replace('/setup')
}
</script>

<template>
  <Transition name="banner-drop">
    <div
      v-if="visible"
      class="flex shrink-0 items-center gap-2 border-b border-line bg-surface-2 px-3 py-1.5"
    >
      <Icon name="wifiOff" :size="14" class="shrink-0 text-danger" />
      <p class="min-w-0 flex-1 truncate text-[12px] text-muted" :title="detail">{{ detail }}</p>
      <button
        type="button"
        class="press flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-[12px] font-medium text-accent disabled:opacity-60"
        :disabled="retrying"
        @click="retry"
      >
        <Icon name="refresh" :size="12" />
        {{ retrying ? '重试中…' : '立即重试' }}
      </button>
      <button
        type="button"
        class="press shrink-0 rounded px-2 py-0.5 text-[12px] text-muted transition-colors hover:text-accent"
        @click="goLogin"
      >
        重新登录
      </button>
    </div>
  </Transition>
</template>
