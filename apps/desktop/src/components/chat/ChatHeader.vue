<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChatMode } from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import IconButton from '@/components/ui/IconButton.vue'
import type { ConversationSummary } from '@/api/endpoints'
import { PHASE_LABEL, type GenerationPhase } from '@/components/chat/generation-phase'

import { useConversationTitle } from '@/composables/conversation'
import { useUiStore } from '@/stores/ui'

const props = defineProps<{
  conversation: ConversationSummary
  typingNames?: string[]
  showMembers?: boolean
  /** AI 会话当前的对话模式：日常闲聊 / 场景扮演 */
  chatMode?: ChatMode
  backable?: boolean
  /** 会话已接入 World：头部出现城市入口 */
  worldEnabled?: boolean
  /** AI 正在生成回复：标题下方显示输入中提示 */
  aiGenerating?: boolean
  /** 生成阶段：决定输入中动画与文案 */
  generationPhase?: GenerationPhase | null
  /** 置顶消息数量；为 0 时不显示入口 */
  pinnedCount?: number
  /** 会话内搜索面板是否打开，决定搜索按钮的按下态 */
  searchOpen?: boolean
}>()

const emit = defineEmits<{
  (e: 'toggle-members'): void
  (e: 'change-mode', mode: ChatMode): void
  (e: 'open-settings'): void
  (e: 'open-world'): void
  (e: 'open-pins'): void
  (e: 'open-search'): void
  (e: 'back'): void
}>()

const ui = useUiStore()
const isGroup = computed(() => props.conversation.type === 'group')
const isAi = computed(() => props.conversation.type === 'ai')
const isRoleplay = computed(() => isAi.value && props.chatMode === ChatMode.Roleplay)
const showModeSwitch = computed(() => isAi.value && ui.roleplayEnabled)

// 模式选择器独占中间一列，保证胶囊始终水平居中
const layoutClass = computed(() =>
  showModeSwitch.value
    ? 'grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]'
    : 'flex',
)

const titleOf = useConversationTitle()
const title = computed(() => titleOf(props.conversation))

const subtitle = computed(() => {
  if (props.aiGenerating) return props.generationPhase ? PHASE_LABEL[props.generationPhase] : '对方正在输入中'
  if (props.typingNames && props.typingNames.length > 0) {
    const names = props.typingNames.slice(0, 3).join('、')
    return `${names} 正在输入…`
  }
  return ''
})

/** 三个点按生成阶段切换动画；没有阶段时用默认跳动 */
const phaseClass = computed(() =>
  props.generationPhase ? `header-typing--${props.generationPhase}` : '',
)

/* 桌面端对话模式切换：选中高亮底按按钮矩形滑动 */
const modeEl = ref<HTMLElement | null>(null)
const modeReady = ref(false)
const modeThumb = ref({ left: 0, top: 0, width: 0, height: 0 })
let modeObserver: ResizeObserver | null = null

const modeThumbStyle = computed(() => ({
  width: `${modeThumb.value.width}px`,
  height: `${modeThumb.value.height}px`,
  transform: `translate(${modeThumb.value.left}px, ${modeThumb.value.top}px)`,
}))

function measureMode(): void {
  const active = modeEl.value?.querySelector<HTMLElement>('[aria-pressed="true"]')
  if (!active) return
  modeThumb.value = {
    left: active.offsetLeft,
    top: active.offsetTop,
    width: active.offsetWidth,
    height: active.offsetHeight,
  }
}

watch(
  () => [props.chatMode, ui.isMobile, ui.roleplayEnabled, isAi.value] as const,
  async () => {
    await nextTick()
    measureMode()
  },
  { immediate: true },
)

onMounted(() => {
  requestAnimationFrame(() => {
    measureMode()
    modeReady.value = true
  })
  if (typeof ResizeObserver !== 'undefined' && modeEl.value) {
    modeObserver = new ResizeObserver(() => measureMode())
    modeObserver.observe(modeEl.value)
  }
})

onBeforeUnmount(() => {
  modeObserver?.disconnect()
  modeObserver = null
})
</script>

<template>
  <header
    class="shrink-0 items-center gap-2 bg-surface px-3"
    :class="[
      layoutClass,
      ui.isMobile
        ? 'min-h-[calc(3.25rem+var(--safe-top))] pt-[var(--safe-top)]'
        : 'h-14',
    ]"
    data-tauri-drag-region
  >
    <div class="flex min-w-0 flex-1 items-center gap-2">
      <button
        v-if="backable"
        type="button"
        class="press shrink-0 rounded-md p-1.5 text-muted active:bg-surface-2"
        title="返回"
        @click="emit('back')"
      >
        <Icon name="arrowLeft" :size="20" />
      </button>

      <div class="min-w-0 flex-1">
        <div
          class="relative h-5 transition-transform duration-200 ease-out"
          :class="subtitle ? '-translate-y-[8px]' : ''"
        >
          <div class="flex h-5 items-center gap-1.5">
            <Transition name="title-swap" mode="out-in">
              <h1 :key="title" class="truncate text-[14px] font-semibold text-text-strong">{{ title }}</h1>
            </Transition>
            <span
              v-if="isAi && ui.showAiBadge"
              class="rounded bg-mention-soft px-1.5 py-0.5 text-[10px] font-medium text-mention"
            >
              AI
            </span>
          </div>
          <Transition name="header-subtitle">
            <p
              v-if="subtitle"
              class="absolute right-0 left-0 top-full flex items-center gap-1 overflow-hidden text-[12px] leading-4 text-muted"
              role="status"
              :aria-label="aiGenerating ? subtitle : undefined"
            >
              <span class="truncate">{{ subtitle }}</span>
              <span
                v-if="aiGenerating"
                class="flex shrink-0 items-center gap-[3px]"
                :class="phaseClass"
                aria-hidden="true"
              >
                <span class="header-typing-dot" style="animation-delay: 0ms" />
                <span class="header-typing-dot" style="animation-delay: 150ms" />
                <span class="header-typing-dot" style="animation-delay: 300ms" />
              </span>
            </p>
          </Transition>
        </div>
      </div>
    </div>

    <div v-if="isAi && ui.roleplayEnabled" class="flex justify-center">
      <div
        v-if="!ui.isMobile"
        ref="modeEl"
        class="relative flex items-center rounded-full bg-surface-2 p-0.5"
        role="group"
        aria-label="对话模式"
      >
        <span
          class="mode-thumb"
          :class="{ 'mode-thumb--static': !modeReady }"
          :style="modeThumbStyle"
          aria-hidden="true"
        />
        <button
          type="button"
          class="press relative z-10 rounded-full px-3 py-1 text-[12px] font-medium transition-colors"
          :class="chatMode === ChatMode.Daily ? 'text-accent-text' : 'text-muted hover:text-text'"
          :aria-pressed="chatMode === ChatMode.Daily"
          aria-label="切换到日常对话"
          @click="emit('change-mode', ChatMode.Daily)"
        >
          日常
        </button>
        <button
          type="button"
          class="press relative z-10 rounded-full px-3 py-1 text-[12px] font-medium transition-colors"
          :class="isRoleplay ? 'text-accent-text' : 'text-muted hover:text-text'"
          :aria-pressed="isRoleplay"
          aria-label="切换到场景扮演"
          @click="emit('change-mode', ChatMode.Roleplay)"
        >
          场景
        </button>
      </div>
      <button
        v-else
        type="button"
        class="flex items-center gap-1 rounded-full bg-surface-2 px-2 py-1 text-[12px] transition-colors active:bg-accent-soft"
        :class="isRoleplay ? 'text-accent' : 'text-muted'"
        :aria-label="
          isRoleplay ? '当前为场景扮演，切换到日常对话' : '当前为日常对话，切换到场景扮演'
        "
        @click="emit('change-mode', isRoleplay ? ChatMode.Daily : ChatMode.Roleplay)"
      >
        <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
        {{ isRoleplay ? '场景扮演' : '日常对话' }}
      </button>
    </div>

    <div class="flex items-center justify-end gap-0.5">
      <IconButton
        icon="search"
        label="在此会话中搜索（Ctrl+F）"
        :size="17"
        :active="searchOpen"
        @click="emit('open-search')"
      />
      <IconButton
        v-if="isGroup"
        icon="panelRight"
        label="成员列表"
        :size="17"
        :active="showMembers"
        @click="emit('toggle-members')"
      />
      <IconButton
        v-if="pinnedCount"
        icon="pin"
        :label="`置顶消息（${pinnedCount}）`"
        :size="17"
        @click="emit('open-pins')"
      />
      <IconButton
        v-if="worldEnabled"
        icon="globe"
        label="城市"
        :size="17"
        @click="emit('open-world')"
      />
      <IconButton icon="settings" label="会话设置" :size="17" @click="emit('open-settings')" />
    </div>
  </header>
</template>
