<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed } from 'vue'
import { renderReleaseNotes } from '@/composables/markdown'
import Dialog from '@/components/ui/form/Dialog.vue'
import Button from '@/components/ui/form/Button.vue'
import {
  cancelDownload,
  dismissUpdateDialog,
  installUpdate,
  requestInstallPermission,
  retryUpdate,
  updaterState,
} from '@/composables/use-updater'
import { CLIENT_VERSION } from '@/version'

const state = updaterState()

const title = computed(() => {
  switch (state.status) {
    case 'downloading':
      return '正在下载更新'
    case 'installing':
      return '正在安装更新'
    case 'needs-permission':
      return '需要安装授权'
    case 'error':
      return '更新失败'
    case 'up-to-date':
      return '已是最新版本'
    default:
      return '发现新版本'
  }
})

/** 下载与安装阶段不可关闭，误触关闭会让半截安装包悬在后台 */
const dismissible = computed(() => state.status !== 'downloading' && state.status !== 'installing')

const percent = computed(() => Math.round(state.progress * 100))

/** 更新说明按 Markdown 渲染，版本日志的标题与列表都有对应样式 */
const renderedNotes = computed(() => (state.notes ? renderReleaseNotes(state.notes) : ''))

/** 只有发现新版本或可以补装时才给主按钮 */
const primaryLabel = computed(() => {
  if (state.status === 'needs-permission') return '去授权'
  if (state.status === 'error') return '重试'
  return '立即更新'
})

const showPrimary = computed(
  () => state.status === 'available' || state.status === 'error' || state.status === 'needs-permission',
)

function runPrimary(): void {
  if (state.status === 'needs-permission') void requestInstallPermission()
  else if (state.status === 'error') retryUpdate()
  else void installUpdate()
}
</script>

<template>
  <Dialog
    v-model:open="state.dialogOpen"
    :title="title"
    :dismissible="dismissible"
    width="md"
    @update:open="(open: boolean) => !open && dismissUpdateDialog()"
  >
    <div class="space-y-3">
      <p v-if="state.version" class="text-[13px] text-text">
        新版本
        <span class="mx-1 rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-[12px] text-text-strong">
          {{ state.version }}
        </span>
        <span class="text-muted">（当前 {{ CLIENT_VERSION }}）</span>
      </p>
      <p v-else-if="state.status === 'up-to-date'" class="text-[13px] text-text">
        当前版本
        <span class="mx-1 rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-[12px] text-text-strong">
          {{ CLIENT_VERSION }}
        </span>
        <span class="text-muted">已是最新</span>
      </p>

      <p v-if="state.size" class="text-[12px] text-muted">
        安装包 {{ state.size }}
        <span v-if="state.mirror" class="mx-1">·</span>
        <span v-if="state.mirror">经 {{ state.mirror.replace(/^https?:\/\//, '').replace(/\/$/, '') }} 下载</span>
      </p>

      <div v-if="renderedNotes" class="ai-md scroll-area release-notes" v-html="renderedNotes" />

      <div v-if="state.status === 'downloading' || state.status === 'installing'">
        <div class="h-1.5 overflow-hidden rounded-full bg-surface-2">
          <div
            class="h-full rounded-full bg-accent transition-[width] duration-200"
            :style="{ width: `${percent}%` }"
          />
        </div>
        <p class="mt-1.5 text-right text-[12px] text-muted">
          {{ state.status === 'installing' ? '安装中，马上就好…' : `${percent}%` }}
        </p>
      </div>

      <p v-if="state.status === 'error'" class="animate-rise-in text-[13px] text-danger"><ErrorText :error="state.error" /></p>
      <p v-else-if="state.status === 'needs-permission'" class="animate-rise-in text-[13px] text-muted">
        <ErrorText :error="state.error" />
        <br />
        打开授权后回到这里再点「立即更新」即可。
      </p>
    </div>

    <template #footer>
      <Button icon="close"
        v-if="state.status === 'downloading' && state.host === 'android'"
        variant="ghost"
        @click="cancelDownload"
      >
        取消下载
      </Button>
      <Button icon="close"
        v-else
        variant="ghost"
        :disabled="state.status === 'downloading' || state.status === 'installing'"
        @click="dismissUpdateDialog"
      >
        {{ state.status === 'error' || state.status === 'needs-permission' || state.status === 'up-to-date' ? '关闭' : '暂不更新' }}
      </Button>
      <Button icon="arrowUp" v-if="showPrimary" variant="primary" @click="runPrimary">
        {{ primaryLabel }}
      </Button>
    </template>
  </Dialog>
</template>
