<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Message } from '@nenochat/shared'
import { useElementSize } from '@vueuse/core'
import Icon from '@/components/ui/Icon.vue'
import { useUiStore } from '@/stores/ui'
import { prefersReducedMotion } from '@/composables/motion'
import { popoverOrigin } from '@/composables/popover-origin'

const props = defineProps<{
  message: Message
  x: number
  y: number
  isOwn: boolean
  canPin: boolean
  canEdit: boolean
  /** 这是本会话最后一条 AI 回复：可以重新生成或接着往下写 */
  canRegenerate?: boolean
  canViewTurnMemory?: boolean
}>()

const ui = useUiStore()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'reply'): void
  (e: 'edit'): void
  (e: 'pin'): void
  (e: 'recall'): void
  (e: 'delete'): void
  (e: 'copied'): void
  (e: 'copy-failed'): void
  (e: 'forward'): void
  (e: 'select'): void
  (e: 'screenshot'): void
  (e: 'regenerate'): void
  (e: 'turn-memory'): void
  (e: 'continue-writing'): void
}>()

const menu = ref<HTMLElement | null>(null)
const { height: menuHeight } = useElementSize(menu, undefined, { box: 'border-box' })
const closing = ref(false)
let closeTimer: ReturnType<typeof setTimeout> | undefined
const confirming = ref<'recall' | 'delete' | null>(null)
/** 长按弹出后，抬手产生的合成 click 不能立刻把面板关掉 */
const openedAt = ref(Date.now())

watch(
  () => props.message.id,
  () => {
    if (closeTimer) clearTimeout(closeTimer)
    closing.value = false
    confirming.value = null
    openedAt.value = Date.now()
  },
)

function closeMenu(): void {
  if (closing.value) return
  stopWatchingOpeningTouch()
  if (!ui.isMobile || prefersReducedMotion()) { emit('close'); return }
  closing.value = true
  closeTimer = setTimeout(() => emit('close'), 150)
}
function requestClose(): void {
  if (Date.now() - openedAt.value < 350) return
  closeMenu()
}

/** 菜单不能超出视口 */
const placement = computed(() => {
  const width = 168
  const height = menuHeight.value || (confirming.value ? 116 : 264)
  return {
    left: Math.min(props.x, window.innerWidth - width - 12),
    top: Math.max(12, Math.min(props.y, window.innerHeight - height - 12)),
    width,
    height,
  }
})
const position = computed(() => ({
  left: `${placement.value.left}px`,
  top: `${placement.value.top}px`,
  transformOrigin: popoverOrigin(props.x, props.y, placement.value),
}))

/** 手机端底部面板的条目样式，桌面端保持紧凑浮层 */
const itemClass = computed(() =>
  ui.isMobile
    ? 'press flex w-full items-center gap-3 px-4 py-3.5 text-left text-[15px] text-text active:bg-surface-2'
    : 'flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-text hover:bg-surface-2',
)
const dangerClass = computed(() =>
  ui.isMobile
    ? 'press flex w-full items-center gap-3 px-4 py-3.5 text-left text-[15px] text-danger active:bg-danger/10'
    : 'flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-danger hover:bg-danger/10',
)

async function copyText(): Promise<void> {
  const messageId = props.message.id
  try {
    await navigator.clipboard.writeText(props.message.content)
    emit('copied')
  } catch {
    emit('copy-failed')
  }
  if (props.message.id === messageId) closeMenu()
}

function onDocumentPointerDown(event: PointerEvent): void {
  if (ui.isMobile) return
  if (menu.value && !menu.value.contains(event.target as Node)) emit('close')
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') closeMenu()
}

function stopWatchingOpeningTouch(): void {
  document.removeEventListener('touchend', onOpeningTouchEnd, true)
  document.removeEventListener('touchcancel', stopWatchingOpeningTouch, true)
}

function onOpeningTouchEnd(event: TouchEvent): void {
  // 抬手的位置可能已经被底部菜单覆盖，阻止这次合成点击落到菜单项上。
  event.preventDefault()
  stopWatchingOpeningTouch()
}

onMounted(() => {
  if (ui.isMobile) {
    document.addEventListener('touchend', onOpeningTouchEnd, { capture: true, passive: false })
    document.addEventListener('touchcancel', stopWatchingOpeningTouch, true)
  }
  document.addEventListener('pointerdown', onDocumentPointerDown)
  document.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  if (closeTimer) clearTimeout(closeTimer)
  stopWatchingOpeningTouch()
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  document.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <Teleport to="body">
    <div v-if="ui.isMobile" class="fixed inset-0 z-50 bg-[var(--scrim)] transition-opacity duration-150" :class="closing ? 'pointer-events-none opacity-0' : 'opacity-100'" @click.self="requestClose" />

    <div
      ref="menu"
      class="fixed z-50 max-h-[calc(100dvh-24px)] overflow-y-auto bg-surface"
      :class="
        ui.isMobile
          ? ['inset-x-0 bottom-0 rounded-t-2xl pb-[var(--safe-bottom)] transition-[transform,opacity] duration-150', closing ? 'pointer-events-none translate-y-full opacity-0' : 'animate-sheet-up']
          : 'pop-in w-[168px] rounded-xl py-1 shadow-[var(--shadow-soft)]'
      "
      :style="ui.isMobile ? undefined : position"
    >
      <p
        v-if="ui.isMobile"
        class="border-b border-line px-4 py-2.5 text-center text-[12px] text-muted"
      >
        消息操作
      </p>

      <template v-if="!confirming">
        <button type="button" :class="itemClass" @click="emit('reply'); closeMenu()">
          <Icon name="reply" :size="ui.isMobile ? 17 : 14" /> 回复
        </button>
        <button type="button" :class="itemClass" @click="copyText">
          <Icon name="copy" :size="ui.isMobile ? 17 : 14" /> 复制文本
        </button>
        <button type="button" :class="itemClass" @click="emit('forward'); closeMenu()">
          <Icon name="forward" :size="ui.isMobile ? 17 : 14" /> 转发
        </button>
        <button type="button" :class="itemClass" @click="emit('select'); closeMenu()">
          <Icon name="check" :size="ui.isMobile ? 17 : 14" /> 多选
        </button>
        <button type="button" :class="itemClass" @click="emit('screenshot'); closeMenu()">
          <Icon name="camera" :size="ui.isMobile ? 17 : 14" /> 生成截图
        </button>
        <button
          v-if="canEdit"
          type="button"
          :class="itemClass"
          @click="emit('edit'); closeMenu()"
        >
          <Icon name="edit" :size="ui.isMobile ? 17 : 14" /> 编辑
        </button>
        <button
          v-if="canPin"
          type="button"
          :class="itemClass"
          @click="emit('pin'); closeMenu()"
        >
          <Icon name="pin" :size="ui.isMobile ? 17 : 14" />
          {{ message.pinnedAt ? '取消置顶' : '置顶' }}
        </button>
        <button
          v-if="canViewTurnMemory"
          type="button"
          :class="itemClass"
          @click="emit('turn-memory'); closeMenu()"
        >
          <Icon name="memory" :size="ui.isMobile ? 17 : 14" /> 本轮发给模型的记忆
        </button>
        <button
          v-if="canRegenerate"
          type="button"
          :class="itemClass"
          @click="emit('regenerate'); closeMenu()"
        >
          <Icon name="refresh" :size="ui.isMobile ? 17 : 14" /> 重新生成
        </button>
        <button
          v-if="canRegenerate"
          type="button"
          :class="itemClass"
          @click="emit('continue-writing'); closeMenu()"
        >
          <Icon name="forward" :size="ui.isMobile ? 17 : 14" /> 接着写
        </button>
        <div class="my-1 h-px bg-line" />
        <button v-if="isOwn" type="button" :class="dangerClass" @click="confirming = 'recall'">
          <Icon name="trash" :size="ui.isMobile ? 17 : 14" /> 撤回
        </button>
        <button type="button" :class="dangerClass" @click="confirming = 'delete'">
          <Icon name="trash" :size="ui.isMobile ? 17 : 14" /> 删除
        </button>
        <button
          v-if="ui.isMobile"
          type="button"
          class="w-full border-t border-line py-3.5 text-[15px] text-muted active:bg-surface-2"
          @click="closeMenu()"
        >
          取消
        </button>
      </template>

      <template v-else>
        <p class="px-3 py-1.5 text-[12px] text-text" :class="ui.isMobile ? 'px-4 pt-3 text-[14px]' : ''">
          {{ confirming === 'delete' ? '删除这条消息？仅对自己生效。' : '撤回这条消息？' }}
        </p>
        <div class="flex gap-1 px-2 pb-1" :class="ui.isMobile ? 'px-4 pb-3 pt-2' : ''">
          <button
            type="button"
            class="flex-1 rounded-lg bg-danger px-2 py-1 text-[12px] font-medium text-white"
            :class="ui.isMobile ? 'py-2.5 text-[14px]' : ''"
            @click="confirming === 'delete' ? emit('delete') : emit('recall'); closeMenu()"
          >
            {{ confirming === 'delete' ? '删除' : '撤回' }}
          </button>
          <button
            type="button"
            class="flex-1 rounded-lg border border-line px-2 py-1 text-[12px] text-muted hover:text-text"
            :class="ui.isMobile ? 'py-2.5 text-[14px]' : ''"
            @click="confirming = null"
          >
            取消
          </button>
        </div>
      </template>
    </div>
  </Teleport>
</template>
