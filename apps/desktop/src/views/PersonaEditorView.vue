<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { AiPersona, AiProvider } from '@nenochat/shared'
import Avatar from '@/components/ui/Avatar.vue'
import Icon from '@/components/ui/Icon.vue'
import Button from '@/components/ui/form/Button.vue'
import Alert from '@/components/ui/form/Alert.vue'
import ConfirmDialog from '@/components/ui/form/ConfirmDialog.vue'
import PersonaEditor from '@/components/settings/PersonaEditor.vue'
import { PERSONA_SECTIONS, PERSONA_SECTION_LIST } from '@/components/settings/persona-sections'
import { aiApi } from '@/api/ai'
import { useAiStore } from '@/stores/ai'
import { useConversationsStore } from '@/stores/conversations'
import { useUiStore } from '@/stores/ui'
import { smoothScrollBehavior } from '@/composables/motion'

const route = useRoute()
const router = useRouter()
const ai = useAiStore()
const conversations = useConversationsStore()
const ui = useUiStore()

const personaId = computed(() => String(route.params.personaId ?? ''))
const isCreate = computed(() => route.name === 'persona-new' || !personaId.value)
const persona = computed<AiPersona | null>(
  () => ai.personas.find((item) => item.id === personaId.value) ?? null,
)

const editor = ref<InstanceType<typeof PersonaEditor> | null>(null)
const providers = ref<AiProvider[]>([])
const loading = ref(true)
const error = ref<unknown>(null)
const saved = ref(false)
const cancelOpen = ref(false)
let savedTimer: ReturnType<typeof setTimeout> | null = null

const scrollEl = ref<HTMLElement | null>(null)
const activeSection = ref(PERSONA_SECTION_LIST[0]!.id)

/** 左侧目录选中底：独立一层跟着当前分组滑动 */
const personaNavEl = ref<HTMLElement | null>(null)
const personaIndicator = reactive({ visible: false, ready: false, x: 0, y: 0, w: 0, h: 0 })
let personaObserver: ResizeObserver | null = null

const personaIndicatorStyle = computed(() => ({
  width: `${personaIndicator.w}px`,
  height: `${personaIndicator.h}px`,
  transform: `translate3d(${personaIndicator.x}px, ${personaIndicator.y}px, 0)`,
}))

function measurePersonaNav(): void {
  const container = personaNavEl.value
  const active = container?.querySelector<HTMLElement>('[data-active="true"]')
  if (!container || !active) {
    personaIndicator.visible = false
    return
  }
  personaIndicator.x = active.offsetLeft
  personaIndicator.y = active.offsetTop
  personaIndicator.w = active.offsetWidth
  personaIndicator.h = active.offsetHeight
  personaIndicator.visible = true
}

watch(activeSection, async () => {
  await nextTick()
  measurePersonaNav()
})

/** 从哪儿来回哪儿去：只接受站内绝对路径，避免把外部地址带进 router */
const backTarget = computed(() => {
  const from = typeof route.query.from === 'string' ? route.query.from : ''
  return from.startsWith('/') && !from.startsWith('//') ? from : '/settings/persona'
})

const dirty = computed(() => editor.value?.dirty ?? false)
const headersTitle = computed(() => (isCreate.value ? '新建 AI 角色' : persona.value?.name ?? '角色设置'))

const statusText = computed(() => {
  if (error.value) return '无法读取角色'
  if (saved.value) return '已保存'
  if (editor.value?.saving) return '保存中…'
  if (dirty.value) return '有未保存的改动'
  return isCreate.value
    ? '填个名字就能用，其余可以慢慢补'
    : '改动保存后对它参与的所有会话生效'
})

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const result = await aiApi.providers()
    providers.value = result.providers
    await ai.load()
    // 直达链接时 store 可能还没拉过：强制补一次，再确认角色真的存在
    if (!isCreate.value && !persona.value) {
      await ai.load(true)
      if (!persona.value) error.value = '这个角色已经不在了，可能已被删除'
    }
  } catch (e) {
    error.value = e instanceof Error ? e : '读取角色失败'
  } finally {
    loading.value = false
  }
}

function flashSaved(): void {
  saved.value = true
  if (savedTimer) clearTimeout(savedTimer)
  savedTimer = setTimeout(() => {
    saved.value = false
  }, 1800)
}

async function onSaved(next: AiPersona): Promise<void> {
  // 保存后 store 里的编辑态要跟着更新，目录、列表与通讯录读的是同一份数据
  ai.upsertLocal(next)
  await ai.load(true).catch(() => undefined)
  await conversations.refresh().catch(() => undefined)
  // 新建时把地址换成真实角色 id，后续再保存就是更新而不是重复创建
  if (isCreate.value) {
    await router.replace({
      name: 'persona-editor',
      params: { personaId: next.id },
      query: route.query,
    })
  }
  flashSaved()
}

function leave(): void {
  void router.push(backTarget.value)
}

/** 有未保存的改动时先确认，省得一路改完点返回白干 */
function requestLeave(): void {
  if (dirty.value) {
    cancelOpen.value = true
    return
  }
  leave()
}

async function goToSection(id: string): Promise<void> {
  activeSection.value = id
  await nextTick()
  document
    .getElementById(id)
    ?.scrollIntoView({ block: 'start', behavior: smoothScrollBehavior() })
}

/** 滚动位置点亮左侧目录 */
function onScroll(): void {
  const container = scrollEl.value
  if (!container) return
  // 到底了就认最后一组，否则最后几组永远等不到触顶
  if (container.scrollTop + container.clientHeight >= container.scrollHeight - 8) {
    activeSection.value = PERSONA_SECTION_LIST[PERSONA_SECTION_LIST.length - 1]!.id
    return
  }
  const containerTop = container.getBoundingClientRect().top
  let current = PERSONA_SECTION_LIST[0]!.id
  for (const section of PERSONA_SECTION_LIST) {
    const element = document.getElementById(section.id)
    if (!element) continue
    if (element.getBoundingClientRect().top - containerTop <= 72) current = section.id
  }
  activeSection.value = current
}

/** Ctrl/Cmd+S 直接保存，长表单不必再回顶部点按钮 */
function onKeydown(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    if (editor.value?.canSave) void editor.value.save()
  }
}

onMounted(() => {
  scrollEl.value?.addEventListener('scroll', onScroll, { passive: true })
  window.addEventListener('keydown', onKeydown)
  requestAnimationFrame(() => {
    measurePersonaNav()
    personaIndicator.ready = true
  })
  if (typeof ResizeObserver !== 'undefined' && personaNavEl.value) {
    personaObserver = new ResizeObserver(() => measurePersonaNav())
    personaObserver.observe(personaNavEl.value)
  }
  void load()
})

watch([loading, persona, () => route.hash], ([busy, target, hash]) => {
  if (!busy && target && hash === '#' + PERSONA_SECTIONS.model.id) {
    void goToSection(PERSONA_SECTIONS.model.id)
  }
}, { flush: 'post' })

onBeforeUnmount(() => {
  scrollEl.value?.removeEventListener('scroll', onScroll)
  window.removeEventListener('keydown', onKeydown)
  personaObserver?.disconnect()
  personaObserver = null
  if (savedTimer) clearTimeout(savedTimer)
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col bg-surface">
    <header
      class="flex shrink-0 items-center gap-2 px-3 pb-2"
      :class="ui.isMobile ? 'pt-[calc(0.5rem+var(--safe-top))]' : 'h-14 pt-0'"
      data-tauri-drag-region
    >
      <button
        type="button"
        class="press grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-surface-2 hover:text-text active:bg-surface-3"
        aria-label="返回"
        @click="requestLeave"
      >
        <Icon name="arrowLeft" :size="18" />
      </button>

      <Avatar
        v-if="persona && !ui.isMobile"
        :name="persona.name"
        :src="persona.avatarUrl"
        :seed="persona.id"
        :size="30"
      />

      <div class="min-w-0 flex-1">
        <p class="flex items-center gap-1.5 truncate text-[15px] font-semibold text-text-strong">
          {{ headersTitle }}
          <span
            v-if="dirty"
            class="shrink-0 rounded bg-accent/12 px-1 text-[10px] font-normal text-accent"
          >
            未保存
          </span>
        </p>
        <p class="truncate text-[11px] text-muted">{{ statusText }}</p>
      </div>

      <Button
        variant="ghost"
        size="sm"
        icon="sparkles"
        title="预览提示词"
        @click="editor?.openPreview()"
      >
        <span class="hidden sm:inline">预览</span>
      </Button>
      <Button icon="close" variant="ghost" size="sm" @click="requestLeave">取消</Button>
      <Button icon="check"
        variant="primary"
        size="sm"
        :loading="Boolean(editor?.saving)"
        :disabled="!editor?.canSave"
        @click="editor?.save()"
      >
        {{ isCreate ? '创建' : '保存' }}
      </Button>
    </header>

    <!-- 窄屏：分组改成横向胶囊，宽屏用左侧目录 -->
    <nav class="flex shrink-0 gap-1.5 overflow-x-auto px-3 pb-2 lg:hidden">
      <button
        v-for="section in PERSONA_SECTION_LIST"
        :key="section.id"
        type="button"
        class="press shrink-0 rounded-full px-2.5 py-1 text-[12px] transition-colors"
        :class="
          activeSection === section.id
            ? 'bg-accent-soft font-medium text-accent'
            : 'bg-surface-2 text-muted'
        "
        @click="goToSection(section.id)"
      >
        {{ section.label }}
      </button>
    </nav>

    <div class="flex min-h-0 flex-1">
      <aside v-if="!ui.isMobile" class="hidden w-[188px] shrink-0 px-3 pb-4 pt-2 lg:block">
        <div ref="personaNavEl" class="relative sticky top-0">
          <p class="mb-1.5 px-2 text-[11px] font-medium uppercase tracking-wide text-muted">
            角色设定
          </p>
          <span
            v-if="personaIndicator.visible"
            class="conv-indicator bg-surface-2"
            :class="{ 'conv-indicator--static': !personaIndicator.ready }"
            :style="personaIndicatorStyle"
            aria-hidden="true"
          />
          <button
            v-for="section in PERSONA_SECTION_LIST"
            :key="section.id"
            type="button"
            class="press relative z-10 mb-0.5 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors"
            :class="
              activeSection === section.id
                ? 'font-medium text-text-strong'
                : 'text-muted hover:bg-surface-2/70 hover:text-text'
            "
            :data-active="activeSection === section.id ? 'true' : 'false'"
            @click="goToSection(section.id)"
          >
            <Icon
              :name="section.icon"
              :size="14"
              :filled="activeSection === section.id"
              :class="activeSection === section.id ? 'text-accent' : ''"
            />
            <span class="min-w-0 flex-1 truncate">{{ section.label }}</span>
          </button>

          <p class="mt-3 px-2 text-[11px] leading-relaxed text-muted">
            改完点右上角保存，或按 Ctrl + S
          </p>
        </div>
      </aside>

      <div ref="scrollEl" class="scroll-area min-w-0 flex-1">
        <div class="mx-auto w-full max-w-[720px] px-4 pb-16 pt-3 md:px-6 md:pt-4">
          <p v-if="loading" class="py-10 text-center text-[12px] text-muted">加载角色…</p>

          <template v-else-if="error">
            <Alert tone="danger" class="mt-4"><ErrorText :error="error" /></Alert>
            <div class="mt-3 flex gap-2">
              <Button icon="arrowLeft" size="sm" @click="leave">返回</Button>
              <Button icon="refresh" size="sm" variant="ghost" @click="load">重试</Button>
            </div>
          </template>

          <PersonaEditor
            v-else
            class="animate-rise-in"
            ref="editor"
            :persona="persona"
            :providers="providers"
            @saved="onSaved"
          />
        </div>
      </div>
    </div>

    <ConfirmDialog
      :open="cancelOpen"
      title="放弃未保存的改动？"
      description="离开后这次的修改不会保留，已保存的内容不受影响。"
      confirm-text="放弃改动"
      @update:open="(value) => !value && (cancelOpen = false)"
      @confirm="
        () => {
          cancelOpen = false
          leave()
        }
      "
    />
  </div>
</template>
