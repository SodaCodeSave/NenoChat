<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { aiApi } from '@/api/ai'
import { ApiError } from '@/api/http'
import Button from '@/components/ui/form/Button.vue'
import ErrorText from '@/components/ui/ErrorText.vue'

const props = defineProps<{ conversationId: string; needsRoleplay?: boolean }>()
const saved = ref('')
const draft = ref('')
const loading = ref(true)
const saving = ref(false)
const editable = ref(false)
const error = ref('')
const status = ref('')

async function load() {
  loading.value = true
  error.value = ''
  try {
    const scene = await aiApi.currentScene(props.conversationId)
    editable.value = scene.editable
    saved.value = draft.value = scene.currentScene ?? ''
  } catch (e) {
    error.value = e instanceof ApiError && e.status === 404
      ? '当前服务器还不支持设置场景。更新服务端后即可使用。'
      : e instanceof Error ? e.message : '无法读取当前场景'
  } finally {
    loading.value = false
  }
}

async function save(value: string | null) {
  if (!editable.value || saving.value) return
  saving.value = true
  error.value = ''
  status.value = ''
  try {
    const scene = await aiApi.setCurrentScene(props.conversationId, value)
    saved.value = draft.value = scene.currentScene ?? ''
    status.value = saved.value ? '已保存场景' : '已清除场景'
  } catch (e) {
    error.value = e instanceof Error ? e.message : '无法保存当前场景'
  } finally {
    saving.value = false
  }
}

onMounted(() => { if (!props.needsRoleplay) void load() })
</script>

<template>
  <section class="enter-rise rounded-xl bg-surface-2 p-4" aria-labelledby="conversation-scene-title">
    <h2 id="conversation-scene-title" class="text-[13px] font-medium text-text-strong">当前场景</h2>
    <p class="mt-1 text-[12px] leading-relaxed text-muted">
      写下时间、地点或正在做的事。只用于这个会话的扮演，不会改写历史和记忆。
    </p>
    <p v-if="needsRoleplay" class="mt-2 text-[12px] text-muted">把上面的对话模式切到「场景」即可设置。</p>
    <p v-else-if="loading" class="mt-2 text-[12px] text-muted" role="status">正在读取…</p>
    <template v-else-if="editable">
      <textarea
        v-model="draft"
        aria-labelledby="conversation-scene-title"
        maxlength="500"
        rows="3"
        placeholder="例如：傍晚，我们在书店躲雨。"
        :disabled="saving"
        class="mt-2 w-full resize-y rounded-lg border border-border bg-surface-1 p-2 text-[13px] text-text-strong"
      />
      <div class="mt-2 flex flex-wrap items-center justify-end gap-2">
        <span class="mr-auto text-[12px] text-muted" role="status">{{ status }}</span>
        <Button size="sm" icon="trash" :disabled="saving || !saved" @click="save(null)">清除</Button>
        <Button size="sm" icon="check" :disabled="saving || draft.trim() === saved" @click="save(draft)">保存</Button>
      </div>
    </template>
    <p v-else-if="!error" class="mt-2 text-[12px] text-muted">仅普通扮演会话可以设置当前场景。</p>
    <div v-if="error" role="alert" class="mt-2 text-[12px] text-muted">
      <ErrorText :error="error" :fallback="error" />
    </div>
    <Button v-if="error && !editable && !loading" class="mt-2" size="sm" icon="refresh" @click="load">重试</Button>
  </section>
</template>
