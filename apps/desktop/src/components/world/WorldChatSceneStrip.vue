<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue'
import type { WorldChatScene, WorldChatScenePerson, WorldClockSnapshot } from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'

const props = defineProps<{ scene: WorldChatScene & { clock?: WorldClockSnapshot }; canAddress: boolean; canEndScene?: boolean }>()
const emit = defineEmits<{ address: [person: WorldChatScenePerson]; 'end-scene': [] }>()

const expanded = ref(false)
const virtualClock = computed(() => props.scene.clock?.mode === 'virtual' ? props.scene.clock : null)
const paused = computed(() => virtualClock.value?.rate === 0)
const elapsed = ref(0)
let timer: ReturnType<typeof setInterval> | undefined

function stopClock(): void {
  if (timer !== undefined) clearInterval(timer)
  timer = undefined
}

// 跳时或定期刷新拿到新快照时重新对齐；这里只推进显示，不轮询服务器。
watch(virtualClock, (snapshot) => {
  stopClock()
  elapsed.value = 0
  if (!snapshot || snapshot.rate <= 0) return
  const receivedAt = performance.now()
  timer = setInterval(() => { elapsed.value = Math.max(0, performance.now() - receivedAt) }, 1_000)
}, { immediate: true })
onScopeDispose(stopClock)

const clockFormat = computed(() => {
  const tz = virtualClock.value?.tz
  if (!tz) return null
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  } catch {
    return null
  }
})
const worldTime = computed(() => {
  const snapshot = virtualClock.value
  if (!snapshot) return null
  if (!elapsed.value || paused.value || !clockFormat.value) return snapshot.hhmm
  return clockFormat.value.format(snapshot.worldNow + elapsed.value * snapshot.rate)
})
const present = computed(() => props.scene.people.filter((person) => person.present))
const away = computed(() => props.scene.people.filter((person) => !person.present))
function addressLabel(person: WorldChatScenePerson): string {
  const twins = present.value.filter((other) => other.name === person.name)
  if (twins.length < 2) return person.name
  const sameRole = twins.filter((other) => other.role === person.role)
  const suffix = sameRole.length > 1 ? ` ${sameRole.findIndex((other) => other.actorId === person.actorId) + 1}` : ''
  return `${person.name}（${person.role}${suffix}）`
}
function address(person: WorldChatScenePerson): void {
  expanded.value = false
  emit('address', person)
}
</script>

<template>
  <section class="pointer-events-none absolute inset-x-0 top-0 z-20 px-3" aria-label="当前城市场景">
    <div aria-hidden="true" data-world-scene-fade class="pointer-events-none absolute inset-x-0 top-0 -z-10 h-14 bg-linear-to-b from-surface/85 via-surface/40 to-transparent sm:h-11" />
    <div class="mx-auto flex max-w-3xl justify-center">
      <button
        type="button"
        class="pointer-events-auto group inline-flex min-h-12 min-w-12 max-w-full items-center rounded-full text-left focus-visible:outline-2 focus-visible:outline-accent sm:min-h-8"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        <span class="inline-flex min-w-0 items-center gap-2 rounded-full bg-raised px-3 py-1 text-[12px] leading-4 text-muted transition-colors group-hover:bg-surface-2 group-hover:text-text group-active:bg-surface-2">
          <Icon name="globe" :size="12" class="shrink-0" />
          <span class="min-w-0 truncate text-text" :title="scene.locationName ?? undefined">{{ scene.locationName ?? '地点未知' }}</span>
          <span v-if="worldTime" class="inline-flex shrink-0 items-baseline gap-1 whitespace-nowrap border-l-[0.5px] border-line pl-2" data-world-virtual-time>
            <span>虚拟</span>
            <time :datetime="worldTime" class="tabular-nums text-text">{{ worldTime }}</time>
            <span v-if="paused">暂停</span>
          </span>
          <Icon name="chevronDown" :size="12" class="shrink-0" :class="{ 'rotate-180': expanded }" />
        </span>
      </button>
      <button v-if="canEndScene" type="button" class="pointer-events-auto min-h-12 px-3 text-xs text-muted hover:text-text sm:min-h-8" @click="emit('end-scene')">结束场景</button>
    </div>
    <div v-if="expanded" class="pointer-events-auto scroll-area mx-auto mb-1 max-h-[min(28dvh,10rem)] w-fit min-w-0 max-w-full space-y-2 overflow-auto rounded-xl bg-raised px-3 py-2 text-[12px] shadow-[var(--shadow-soft)] sm:max-w-md">
      <p v-if="!present.length" class="text-muted">暂无在场人物</p>
      <ul v-if="present.length" class="flex flex-wrap gap-2" aria-label="在场人物">
        <li v-for="person in present" :key="person.actorId" class="max-w-full">
          <button
            v-if="person.canMention"
            type="button"
            class="min-h-12 max-w-full truncate rounded-md bg-raised px-2 text-text hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-[var(--field-ring)] disabled:opacity-40 sm:min-h-8"
            :disabled="!canAddress"
            :aria-label="`与${addressLabel(person)}搭话`"
            :title="person.role"
            @click="address(person)"
          >@{{ addressLabel(person) }}</button>
          <span v-else class="inline-flex min-h-8 max-w-full items-center truncate px-2 text-text" :title="person.role">{{ person.name }}</span>
        </li>
      </ul>
      <ul v-if="away.length" class="space-y-1 text-muted" aria-label="不在场的人物">
        <li v-for="person in away" :key="person.actorId" class="flex min-w-0 justify-between gap-2">
          <span class="truncate">{{ person.name }}</span>
          <span class="min-w-0 truncate">{{ person.locationName || '位置未知' }}</span>
        </li>
      </ul>
    </div>
  </section>
</template>
