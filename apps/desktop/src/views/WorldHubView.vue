<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { WorldSummary } from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import BetaTag from '@/components/world/BetaTag.vue'
import WorldDeleteDialog from '@/components/world/WorldDeleteDialog.vue'
import WorldIntroDialog from '@/components/world/WorldIntroDialog.vue'
import { useLongPress } from '@/composables/use-long-press'
import { NENO_WORLD_NAME } from '@/components/world/branding'
import { copyToClipboard } from '@/api/error-display'
import { useUiStore } from '@/stores/ui'
import { useWorldStore } from '@/stores/world'

/**
 * NenoWorld 首页：每座城是一套独立的时间、人物与钱包。
 * 这里只做选城与建城，具体观察进详情页。
 */
const router = useRouter()
const world = useWorldStore()
const ui = useUiStore()

/** 第一次进来先讲清楚这是个什么东西，看完就不再打扰 */
const introOpen = ref(false)

const loading = ref(true)
const creating = ref(false)
const error = ref('')
/** 模板 id → 名字，列表里给个可读的来源 */
const templateName = ref<Record<string, string>>({})

const worlds = computed(() => world.worlds)

function dayOf(ts: number): string {
  return new Date(ts).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
}

async function refresh(): Promise<void> {
  loading.value = true
  try {
    await world.loadWorlds(true)
    const templates = await world.loadTemplates()
    templateName.value = Object.fromEntries(templates.map((row) => [row.id, row.name]))
  } finally {
    loading.value = false
  }
}

async function create(): Promise<void> {
  if (creating.value) return
  creating.value = true
  error.value = ''
  try {
    const id = await world.createWorld()
    if (!id) {
      error.value = '创建失败，稍后再试'
      return
    }
    await router.push(`/world/${id}`)
  } finally {
    creating.value = false
  }
}

function open(row: WorldSummary): void {
  void router.push(`/world/${row.id}`)
}

/* ------------------------- 右键 / 长按菜单 ------------------------- */

const menu = ref<{ id: string; x: number; y: number } | null>(null)
const pendingDelete = ref<WorldSummary | null>(null)
const deleting = ref(false)
const notice = ref('')
const deleteOpen = computed({
  get: () => pendingDelete.value !== null,
  set: (value: boolean) => {
    if (!value) pendingDelete.value = null
  },
})
let menuOpenedAt = 0
const pressedId = ref('')

const menuTarget = computed(() => {
  const current = menu.value
  return current ? (worlds.value.find((row) => row.id === current.id) ?? null) : null
})

function openMenu(payload: { id: string; x: number; y: number }): void {
  menuOpenedAt = Date.now()
  menu.value = payload
}

function closeMenu(): void {
  if (Date.now() - menuOpenedAt < 350) return
  menu.value = null
}

function onContext(event: MouseEvent, row: WorldSummary): void {
  if (ui.isMobile) return
  event.preventDefault()
  openMenu({ id: row.id, x: event.clientX, y: event.clientY })
}

function copyName(): void {
  const target = menuTarget.value
  if (!target) return
  void copyToClipboard(target.name)
  menu.value = null
}

const press = useLongPress((x, y) => {
  if (pressedId.value) openMenu({ id: pressedId.value, x, y })
})

function onTouchStart(event: TouchEvent, row: WorldSummary): void {
  if (!ui.isMobile) return
  pressedId.value = row.id
  press.onTouchStart(event)
}

function onCardClick(row: WorldSummary): void {
  if (press.consumeLongPressed()) return
  open(row)
}

function askDelete(): void {
  const target = menuTarget.value
  if (!target) return
  pendingDelete.value = target
  menu.value = null
}

async function confirmDelete(): Promise<void> {
  const target = pendingDelete.value
  if (!target || deleting.value) return
  deleting.value = true
  error.value = ''
  try {
    const unbound = await world.deleteWorld(target.id)
    if (unbound === null) {
      pendingDelete.value = null
      error.value = '删除失败，稍后再试'
      return
    }
    pendingDelete.value = null
    notice.value =
      unbound > 0 ? `已删除「${target.name}」，同时解绑了 ${unbound} 个会话` : `已删除「${target.name}」`
  } finally {
    deleting.value = false
  }
}

function closeIntro(): void {
  ui.markNenoWorldIntroSeen()
}

onMounted(() => {
  if (ui.nenoWorldEnabled && !ui.nenoWorldIntroSeen) introOpen.value = true
  window.addEventListener('click', closeMenu)
  window.addEventListener('scroll', closeMenu, true)
  void refresh()
})

onBeforeUnmount(() => {
  window.removeEventListener('click', closeMenu)
  window.removeEventListener('scroll', closeMenu, true)
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <header class="flex h-14 shrink-0 items-center gap-2 bg-surface px-4" data-tauri-drag-region>
      <div class="min-w-0 flex-1">
        <h1 class="flex items-center gap-1.5 text-[14px] font-semibold text-text-strong">
          {{ NENO_WORLD_NAME }}
          <BetaTag />
        </h1>
        <p class="truncate text-[11px] text-muted">一座城 = 一套独立的时间、人物与钱包</p>
      </div>
      <button
        type="button"
        class="flex items-center gap-1.5 rounded-lg bg-surface-3 px-2.5 py-1.5 text-[12px] font-medium text-text transition-colors hover:bg-surface-2"
        @click="router.push('/world/new')"
      >
        <Icon name="sparkles" :size="14" />
        AI 造城
      </button>
      <button
        type="button"
        class="flex items-center gap-1.5 rounded-lg bg-accent px-2.5 py-1.5 text-[12px] font-medium text-accent-text transition-opacity hover:opacity-90 disabled:opacity-50"
        :disabled="creating"
        @click="create"
      >
        <Icon name="plus" :size="14" />
        {{ creating ? '创建中…' : '新建世界' }}
      </button>
    </header>

    <div class="scroll-area min-h-0 flex-1 overflow-y-auto px-4 py-4">
      <div class="mx-auto flex max-w-[960px] flex-col gap-3">
        <p v-if="error" class="rounded-lg bg-surface-2 px-3 py-2 text-[12px] text-danger"><ErrorText :error="error" /></p>
        <p v-else-if="notice" class="rounded-lg bg-surface-2 px-3 py-2 text-[12px] text-success">{{ notice }}</p>

        <div v-if="loading && worlds.length === 0" class="py-10 text-center text-[12px] text-muted">
          正在读取世界…
        </div>

        <!-- 空状态：模板城市是唯一入口，不让用户对着空列表发呆 -->
        <div
          v-else-if="worlds.length === 0"
          class="flex flex-col items-center gap-3 rounded-xl bg-surface-2 px-4 py-10 text-center"
        >
          <Icon name="globe" :size="28" class="text-muted" />
          <div>
            <p class="text-[13px] font-medium text-text-strong">还没有世界</p>
            <p class="mt-1 text-[12px] leading-relaxed text-muted">
              建一个河岸小镇，角色就会有真实的位置、工作与钱包。<br />
              聊天仍然是主界面，城市只用来观察。
            </p>
          </div>
          <button
            type="button"
            class="rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium text-accent-text transition-opacity hover:opacity-90 disabled:opacity-50"
            :disabled="creating"
            @click="create"
          >
            {{ creating ? '正在建城…' : '创建河岸小镇' }}
          </button>
        </div>

        <div v-else class="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          <button
            v-for="(row, index) in worlds"
            :key="row.id"
            type="button"
            class="press stagger-rise group flex flex-col items-start gap-1 rounded-xl bg-surface-2 px-3.5 py-3 text-left transition-colors hover:bg-surface-3"
            :style="{ '--i': index }"
            @click="onCardClick(row)"
            @contextmenu="onContext($event, row)"
            @touchstart.passive="onTouchStart($event, row)"
            @touchmove.passive="press.onTouchMove"
            @touchend="press.onTouchEnd"
            @touchcancel="press.onTouchEnd"
          >
            <div class="flex w-full items-baseline justify-between gap-2">
              <span class="truncate text-[13.5px] font-medium text-text-strong">{{ row.name }}</span>
              <Icon
                name="arrowLeft"
                :size="15"
                class="shrink-0 rotate-180 text-muted transition-transform group-hover:translate-x-0.5"
              />
            </div>
            <p class="text-[11.5px] text-muted">
              {{ templateName[row.templateId] ?? '自建世界' }} · {{ row.tz }}
            </p>
            <p class="text-[11.5px] text-muted">
              {{ row.currency }} · 创建于 {{ dayOf(row.createdAt) }}
            </p>
          </button>
        </div>

        <p v-if="worlds.length > 0" class="px-1 text-[11px] leading-relaxed text-muted">
          世界在没人看着的时候也在运转：NPC 按作息上班、店铺照常营业、时间与现实 1:1。
        </p>
      </div>
    </div>
  </div>

  <!-- 右键 / 长按菜单 -->
  <Teleport to="body">
    <template v-if="menu">
      <div v-if="ui.isMobile" class="animate-fade-in fixed inset-0 z-50 bg-[var(--scrim)]" @click="closeMenu">
        <div
          class="animate-sheet-up absolute inset-x-0 bottom-0 overflow-hidden rounded-t-2xl border-t border-line bg-surface pb-[var(--safe-bottom)]"
          @click.stop
        >
          <p class="truncate border-b border-line px-4 py-3 text-center text-[12px] text-muted">
            {{ menuTarget?.name }}
          </p>
          <button
            type="button"
            class="flex w-full items-center gap-3 px-4 py-3.5 text-left text-[15px] text-text active:bg-surface-2"
            @click="copyName"
          >
            <Icon name="copy" :size="17" />
            复制世界名称
          </button>
          <button
            type="button"
            class="flex w-full items-center gap-3 px-4 py-3.5 text-left text-[15px] text-danger active:bg-surface-2"
            @click="askDelete"
          >
            <Icon name="trash" :size="17" />
            删除世界
          </button>
          <button
            type="button"
            class="w-full border-t border-line py-3.5 text-[15px] text-muted active:bg-surface-2"
            @click="menu = null"
          >
            取消
          </button>
        </div>
      </div>

      <div
        v-else
        class="pop-in fixed z-50 min-w-[168px] origin-top-left overflow-hidden rounded-xl border border-line bg-surface py-1 shadow-[var(--shadow-soft)]"
        :style="{ left: `${menu.x}px`, top: `${menu.y}px` }"
        @click.stop
      >
        <button
          type="button"
          class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-surface-2"
          @click="copyName"
        >
          <Icon name="copy" :size="14" />
          复制世界名称
        </button>
        <button
          type="button"
          class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-danger hover:bg-surface-2"
          @click="askDelete"
        >
          <Icon name="trash" :size="14" />
          删除世界
        </button>
      </div>
    </template>
  </Teleport>

  <WorldDeleteDialog
    v-model:open="deleteOpen"
    :world-name="pendingDelete?.name ?? ''"
    :loading="deleting"
    @confirm="confirmDelete"
  />
  <WorldIntroDialog v-model:open="introOpen" @close="closeIntro" />
</template>
