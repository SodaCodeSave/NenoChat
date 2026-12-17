<script setup lang="ts">
import { ref } from 'vue'
import Icon from '@/components/ui/Icon.vue'

/**
 * 图片消息下方的调试行：显示本次生图真正使用的提示词，可展开全文、一键复制。
 */
const props = defineProps<{
  prompt: string
}>()

const expanded = ref(false)
const copied = ref(false)
let copyTimer = 0

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(props.prompt)
    copied.value = true
    if (copyTimer) window.clearTimeout(copyTimer)
    copyTimer = window.setTimeout(() => (copied.value = false), 1500)
  } catch {
    /* 剪贴板不可用时静默失败 */
  }
}
</script>

<template>
  <div class="mx-4 my-0.5 text-[11px] leading-relaxed text-muted/80">
    <div class="flex items-start gap-1.5">
      <span class="shrink-0 rounded bg-surface-2 px-1 font-mono text-[10px] text-muted">debug</span>
      <button
        type="button"
        class="min-w-0 flex-1 text-left hover:text-text"
        :title="expanded ? '收起提示词' : '展开完整提示词'"
        @click="expanded = !expanded"
      >
        <span class="text-muted/60">生图提示词 </span>
        <span :class="expanded ? 'break-all' : 'truncate'">{{ prompt }}</span>
        <Icon
          name="chevronRight"
          :size="12"
          class="ml-1 inline-block align-[-1px] transition-transform duration-200"
          :class="expanded ? 'rotate-90' : ''"
        />
      </button>
      <button
        type="button"
        class="shrink-0 rounded p-0.5 text-muted transition-colors hover:bg-surface-2 hover:text-text"
        :class="copied ? 'copy-pop' : ''"
        :title="copied ? '已复制' : '复制提示词'"
        @click="copy"
      >
        <Icon :name="copied ? 'check' : 'copy'" :size="12" />
      </button>
    </div>
  </div>
</template>
