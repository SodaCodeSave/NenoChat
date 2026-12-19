<script setup lang="ts">
import { computed, watch, ref } from 'vue'
import type { WorldMapView, WorldTransactionView } from '@nenochat/shared'
import Select from '@/components/ui/form/Select.vue'

type Progress = { active: boolean; cursor: number; startedAt: number; actorId: string | null }
const props = defineProps<{
  map: WorldMapView
  serverId: string | null
  userId: string | null
  focusActorId?: string | null
  transactions: WorldTransactionView[]
}>()
const emit = defineEmits<{ visit: [actorId: string]; locate: [locationId: string] }>()
const progress = ref<Progress>({ active: false, cursor: 0, startedAt: 0, actorId: null })
const scoped = computed(() => {
  if (!props.serverId || !props.userId || props.map.world.ownerId !== props.userId) return null
  return 'nenochat.world.first-day.v1.' + JSON.stringify([props.serverId, props.userId, props.map.world.id])
})
const self = computed(() => props.map.actors.find(a => a.isSelf))
const people = computed(() => props.map.actors.filter(a => a.kind === 'ai' && !a.isSelf))
const hinted = computed(() => people.value.find(a => a.id === props.focusActorId))
const person = computed(() => people.value.find(a => a.id === (progress.value.actorId ?? hinted.value?.id)))
const home = computed(() => props.map.locations.find(location => location.id === self.value?.homeLocationId))
const choices = computed(() => people.value.map(a => ({ label: a.name, value: a.id })))
function blank(): Progress { return { active: false, cursor: 0, startedAt: 0, actorId: null } }
function persist() {
  if (!scoped.value) return
  try { localStorage.setItem(scoped.value, JSON.stringify(progress.value)) } catch {}
}
watch(scoped, key => {
  progress.value = blank()
  if (!key) return
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Progress> | null
    if (v && typeof v.active === 'boolean' && typeof v.cursor === 'number' && Number.isInteger(v.cursor)
      && v.cursor >= 0 && v.cursor <= 3 && typeof v.startedAt === 'number'
      && Number.isFinite(v.startedAt) && (typeof v.actorId === 'string' || v.actorId === null)) {
      progress.value = { active: v.active, cursor: v.cursor, startedAt: v.startedAt, actorId: v.actorId }
    }
  } catch {}
}, { immediate: true, flush: 'sync' })
function start() {
  if (!scoped.value) return
  if (progress.value.cursor === 3) progress.value = blank()
  progress.value.active = true
  progress.value.actorId ??= hinted.value?.id ?? null
  progress.value.startedAt ||= Date.now()
  persist()
}
function dismiss() { progress.value.active = false; persist() }
function next() { progress.value.cursor = Math.min(3, progress.value.cursor + 1); persist() }
function changeActor(value: string | number | null) {
  if (!people.value.some(a => a.id === value)) return
  progress.value.actorId = String(value)
  persist()
}
const done = computed(() => [
  !!person.value?.locationId && self.value?.locationId === person.value.locationId,
  props.transactions.some(t => t.kind === 'purchase' && t.createdAt >= progress.value.startedAt),
  !!home.value && self.value?.locationId === home.value.id,
])
</script>

<template>
  <section v-if="scoped" class="world-info-block text-[12px] text-text" aria-label="小镇第一天">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 class="text-[13px] font-medium">小镇第一天</h2>
      <button v-if="!progress.active && hinted?.locationId && hinted.locationId !== self?.locationId" type="button" class="press min-h-11 rounded-lg bg-accent-soft px-3 text-accent" @click="emit('visit', hinted.id)">去见 TA</button>
      <button v-if="!progress.active" type="button" class="press min-h-11 px-3 text-accent" @click="start">{{ progress.startedAt ? '继续第一天' : '开始第一天' }}</button>
      <button v-else type="button" class="press min-h-11 px-3 text-muted" @click="dismiss">稍后再说</button>
    </div>
    <p v-if="!progress.active" class="text-muted">三个可跳过的小提示，随时回来继续。</p>
    <template v-else-if="progress.cursor < 3">
      <p class="text-muted">{{ progress.cursor + 1 }}/3 · {{ ['见个面', '逛逛店铺', '回家看看'][progress.cursor] }}</p>
      <div v-if="progress.cursor === 0">
        <Select v-if="choices.length > 1 || !person" :model-value="person?.id ?? null" :options="choices" size="sm" placeholder="选一位角色" aria-label="第一次见面的角色" @update:model-value="changeActor" />
        <p v-if="person?.locationId">{{ person.name }}在{{ person.locationName || '地图上的位置' }}。先看目的地，走不走由你决定。</p>
        <p v-else-if="!choices.length" class="text-muted">这个世界还没有会话角色。这一步可以跳过。</p>
        <p v-else-if="person" class="text-muted">目前不知道 TA 在哪，这一步可以跳过。</p>
        <button v-if="person?.locationId && !done[0]" type="button" class="press min-h-11 rounded-lg bg-accent-soft px-3 text-accent" @click="emit('visit', person.id)">去见 TA</button>
      </div>
      <p v-if="progress.cursor === 1">去营业中的店，打开「此处可以做什么」里的菜单。挑选和付款都由你确认，不买也可以跳过。</p>
      <div v-if="progress.cursor === 2">
        <p v-if="home">在地图上找到{{ home.name }}，回家后看看住房和背包。</p>
        <p v-else class="text-muted">还没有登记住址，可以先跳过，之后再到住房设置。</p>
        <button v-if="home && !done[2]" type="button" class="press min-h-11 rounded-lg bg-accent-soft px-3 text-accent" @click="emit('locate', home.id)">在地图看家</button>
      </div>
      <button v-if="done[progress.cursor]" type="button" class="press min-h-11 rounded-lg bg-accent-soft px-3 text-accent" @click="next">已完成，下一步</button>
      <button v-else type="button" class="press min-h-11 px-3 text-muted" @click="next">跳过这一步</button>
    </template>
    <p v-else>第一天到这里。以后进镇可以直接看看当前位置能做什么。</p>
  </section>
</template>
