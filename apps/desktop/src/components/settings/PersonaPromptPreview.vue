<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, ref, watch } from 'vue'
import { ChatMode } from '@nenochat/shared'
import Dialog from '@/components/ui/form/Dialog.vue'
import Alert from '@/components/ui/form/Alert.vue'
import Icon from '@/components/ui/Icon.vue'
import { aiApi, type PersonaInput, type PromptPreview } from '@/api/ai'

const props = defineProps<{
  /** 编辑器里的草稿；未保存的内容也会出现在预览里 */
  persona: PersonaInput
  personaId?: string | null
}>()

const open = defineModel<boolean>('open', { default: false })

const loading = ref(false)
const error = ref<unknown>(null)
const preview = ref<PromptPreview | null>(null)
/** 按哪种模式预览：同一个人设在两种模式下的上下文差别很大，值得对照看 */
const chatMode = ref<ChatMode>(ChatMode.Daily)

const MODE_OPTIONS: Array<{ value: ChatMode; label: string }> = [
  { value: ChatMode.Daily, label: '日常对话' },
  { value: ChatMode.Roleplay, label: '场景扮演' },
]

const ROLE_LABELS: Record<string, string> = {
  system: 'system',
  user: 'user',
  assistant: 'assistant',
  tool: 'tool',
}

/** 系统提示词的解析方式，直接说人话，避免让用户去猜 {{original}} 干了什么 */
const modeNote = computed(() => {
  switch (preview.value?.systemPromptMode) {
    case 'replace':
      return '角色提示词替换了全局提示词：日常平台规则不再发送；场景扮演仍保留最小扮演输出契约。'
    case 'placeholder':
      return '{{original}} 已替换成全局提示词，全局提示词不会再重复追加一次。'
    case 'none':
      return '这个角色没有专属系统提示词，用的是全局提示词。'
    default:
      return '全局提示词在前，角色提示词追加在后。'
  }
})

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const draft: Partial<PersonaInput> = {
      ...props.persona,
      name: props.persona.name.trim() || '未命名角色',
    }
    // cardRaw 是导入留档，不参与提示词组装，别让一整张原始卡跟着请求走
    draft.cardRaw = undefined
    preview.value = await aiApi.previewPrompt({
      personaId: props.personaId ?? undefined,
      persona: draft,
      chatMode: chatMode.value,
    })
  } catch (e) {
    error.value = e instanceof Error ? e : '预览失败'
    preview.value = null
  } finally {
    loading.value = false
  }
}

// 每次打开都重新取一次：编辑器里改了字段，预览要跟着变
watch(open, (value) => {
  if (value) void load()
})

// 切模式立即重取，两种模式的差异点（规则、记忆、日程）一眼能对上
watch(chatMode, () => {
  if (open.value) void load()
})
</script>

<template>
  <Dialog v-model:open="open" title="提示词预览" width="lg" description="这就是本次请求最终发给模型的上下文">
    <div class="max-h-[60vh] space-y-2 overflow-y-auto pr-1">
      <div class="flex gap-1">
        <button
          v-for="option in MODE_OPTIONS"
          :key="option.value"
          type="button"
          class="rounded-full px-2.5 py-1 text-[12px] transition-colors"
          :class="
            chatMode === option.value
              ? 'bg-accent-soft font-medium text-accent'
              : 'bg-surface-2 text-muted'
          "
          @click="chatMode = option.value"
        >
          {{ option.label }}
        </button>
      </div>

      <Alert v-if="error" tone="danger"><ErrorText :error="error" /></Alert>

      <div v-if="loading" class="py-8 text-center text-[12px] text-muted">正在组装上下文…</div>

      <template v-else-if="preview">
        <p class="rounded-lg bg-surface-2 px-2.5 py-2 text-[12px] leading-relaxed text-muted">
          {{ modeNote }}
        </p>

        <div class="flex flex-wrap gap-1">
          <span
            v-for="part in preview.parts"
            :key="part.source"
            class="rounded-md bg-accent/10 px-1.5 py-0.5 text-[11px] text-accent"
          >
            {{ part.label }} · {{ part.tokens }} tok
          </span>
        </div>

        <div class="space-y-1.5">
          <div v-for="(message, index) in preview.messages" :key="index" class="rounded-lg border border-line">
            <div class="flex items-center gap-1.5 border-b border-line bg-surface-2/60 px-2 py-1">
              <Icon :name="message.role === 'user' ? 'user' : 'sparkles'" :size="11" class="text-muted" />
              <span class="text-[11px] font-medium uppercase tracking-wide text-muted">
                {{ ROLE_LABELS[message.role] ?? message.role }}
              </span>
            </div>
            <pre class="max-h-64 overflow-y-auto whitespace-pre-wrap break-words px-2.5 py-2 text-[12px] leading-relaxed text-text">{{ message.content }}</pre>
          </div>
        </div>

        <p class="pt-1 text-[11px] leading-relaxed text-muted/80">
          预览只含固定前缀与一条示例输入，不含真实历史、记忆与连接器资料；角色已接入世界时，场景扮演预览会带上世界概览与当前世界状态。
        </p>
      </template>
    </div>
  </Dialog>
</template>
