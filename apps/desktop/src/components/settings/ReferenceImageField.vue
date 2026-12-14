<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, ref, watch } from 'vue'
import Button from '@/components/ui/form/Button.vue'
import { resolveFileUrl } from '@/api/http'
import { uploadFile } from '@/api/files'

const props = withDefaults(
  defineProps<{
    /** 已保存的参考图地址（服务端附件相对路径） */
    src?: string | null
    disabled?: boolean
  }>(),
  { src: null, disabled: false },
)

const emit = defineEmits<{
  (e: 'change', url: string | null): void
}>()

const input = ref<HTMLInputElement | null>(null)
const uploading = ref(false)
const progress = ref(0)
const error = ref<unknown>(null)
/** 本地预览优先：上传完成后换成服务端地址，观感无跳变 */
const preview = ref<string | null>(props.src ?? null)

watch(
  () => props.src,
  (value) => {
    preview.value = value ?? null
  },
)

const previewUrl = computed(() => resolveFileUrl(preview.value))
const label = computed(() => (uploading.value ? `上传中 ${progress.value}%` : props.src ? '更换参考图' : '上传参考图'))

function pick(): void {
  if (props.disabled || uploading.value) return
  input.value?.click()
}

async function onChange(event: Event): Promise<void> {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  // 允许再次选同一个文件
  target.value = ''
  if (!file) return

  if (!file.type.startsWith('image/')) {
    error.value = '请选择图片文件'
    return
  }
  if (file.size > 10 * 1024 * 1024) {
    error.value = '图片不能超过 10MB'
    return
  }

  error.value = null
  uploading.value = true
  progress.value = 0
  const localUrl = URL.createObjectURL(file)
  preview.value = localUrl

  try {
    const attachment = await uploadFile(file, {
      kind: 'file',
      onProgress: (percent) => {
        progress.value = percent
      },
    })
    preview.value = attachment.url
    emit('change', attachment.url)
  } catch (e) {
    preview.value = props.src ?? null
    error.value = e instanceof Error ? e : '上传失败'
  } finally {
    URL.revokeObjectURL(localUrl)
    uploading.value = false
  }
}

function clear(): void {
  if (props.disabled || uploading.value) return
  preview.value = null
  error.value = null
  emit('change', null)
}
</script>

<template>
  <div class="flex items-start gap-3">
    <button
      type="button"
      class="relative h-[104px] w-[78px] shrink-0 overflow-hidden rounded-lg border border-line bg-surface-2 transition-opacity"
      :class="disabled || uploading ? 'cursor-not-allowed opacity-70' : 'hover:opacity-90'"
      :title="label"
      @click="pick"
    >
      <img v-if="previewUrl" :src="previewUrl" alt="角色参考图" class="h-full w-full object-cover" />
      <span v-else class="grid h-full w-full place-items-center text-[11px] text-muted">没有参考图</span>
      <span
        v-if="uploading"
        class="absolute inset-0 grid place-items-center bg-[#0b0b0a]/45 text-[10px] font-medium text-white"
      >
        {{ progress }}%
      </span>
    </button>

    <div class="min-w-0 flex-1 space-y-1.5">
      <div class="flex flex-wrap items-center gap-2">
        <Button size="sm" icon="upload" :disabled="disabled || uploading" @click="pick">
          {{ label }}
        </Button>
        <Button v-if="preview && !uploading" size="sm" variant="ghost" icon="close" @click="clear">移除</Button>
      </div>
      <p v-if="error" class="text-[12px] text-danger"><ErrorText :error="error" /></p>
      <p v-else class="text-[11px] leading-relaxed text-muted">
        生图时作为图生图的输入图，让模型照着这张图的人画；建议正脸、干净背景、单人构图。
      </p>
    </div>

    <input ref="input" type="file" accept="image/*" class="hidden" @change="onChange" />
  </div>
</template>
