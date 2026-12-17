<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import Icon from '../Icon.vue'
import type { IconName } from '../icons'

export interface TabItem {
  value: string
  label: string
  icon?: IconName
  count?: number
}

withDefaults(
  defineProps<{
    tabs: TabItem[]
    ariaLabel?: string
    size?: 'sm' | 'md'
  }>(),
  { ariaLabel: '', size: 'md' },
)

const model = defineModel<string>({ default: '' })

/** 下划线指示条：按当前标签的实际矩形滑动，切换时跟着滑过去 */
const rootEl = ref<HTMLElement | null>(null)
const indicatorReady = ref(false)
const indicator = ref({ left: 0, width: 0 })
let observer: ResizeObserver | null = null

const indicatorStyle = computed(() => ({
  width: `${indicator.value.width}px`,
  transform: `translateX(${indicator.value.left}px)`,
}))

function measure(): void {
  const active = rootEl.value?.querySelector<HTMLElement>('[data-state="active"]')
  if (!active) return
  indicator.value = { left: active.offsetLeft, width: active.offsetWidth }
}

watch(
  model,
  async () => {
    await nextTick()
    measure()
  },
  { immediate: true },
)

onMounted(() => {
  requestAnimationFrame(() => {
    measure()
    indicatorReady.value = true
  })
  if (typeof ResizeObserver !== 'undefined' && rootEl.value) {
    observer = new ResizeObserver(() => measure())
    observer.observe(rootEl.value)
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})
</script>

<template>
  <TabsRoot v-model="model" class="min-w-0">
    <div ref="rootEl" class="relative">
      <TabsList
        class="flex items-center gap-1 border-b border-line"
        :aria-label="ariaLabel || undefined"
      >
        <TabsTrigger
          v-for="tab in tabs"
          :key="tab.value"
          :value="tab.value"
          :class="[
            'relative -mb-px flex items-center gap-1.5 font-medium text-muted outline-none transition-colors hover:text-text focus-visible:ring-2 focus-visible:ring-accent/20 data-[state=active]:text-text-strong',
            size === 'sm' ? 'px-2.5 pb-1.5 pt-1 text-[12px]' : 'px-3 pb-2 pt-1.5 text-[13px]',
          ]"
        >
          <Icon v-if="tab.icon" :name="tab.icon" :size="13" />
          {{ tab.label }}
          <span
            v-if="tab.count !== undefined"
            class="rounded-full bg-surface-2 px-1.5 text-[11px] tabular-nums text-muted"
          >
            {{ tab.count }}
          </span>
        </TabsTrigger>
      </TabsList>
      <span
        class="tabs-indicator"
        :class="{ 'tabs-indicator--static': !indicatorReady }"
        :style="indicatorStyle"
        aria-hidden="true"
      />
    </div>
    <slot />
  </TabsRoot>
</template>
