<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { WorldMapView } from '@nenochat/shared'
import WorldRepurchase from './WorldRepurchase.vue'
import { useConversationsStore } from '@/stores/conversations'
import { worldApi } from '@/api/world'

const props = defineProps<{ map: WorldMapView }>()
const router = useRouter()
const conversations = useConversationsStore()
const sceneChoices = ref<Array<{ id: string; title: string }>>([])
const sceneState = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
let sceneRequest = 0
async function chooseScene() {
  if (sceneState.value === 'loading') return
  const worldId = props.map.world.id
  const request = ++sceneRequest
  sceneState.value = 'loading'
  try {
    await conversations.refresh()
    const candidates = conversations.aiConversations
    const bindings = await Promise.allSettled(candidates.map(c => worldApi.sessionWorld(c.id)))
    if (props.map.world.id !== worldId || request !== sceneRequest) return
    if (bindings.length && bindings.every(binding => binding.status === 'rejected')) {
      sceneState.value = 'error'
      return
    }
    const nearby = new Set(people.value.map(person => person.id))
    sceneChoices.value = candidates.filter((_, i) => {
      const binding = bindings[i]
      return binding?.status === 'fulfilled' && binding.value.world?.id === worldId
        && !!binding.value.actorId && nearby.has(binding.value.actorId)
    }).map(c => ({ id: c.id, title: c.name || '场景会话' }))
    sceneState.value = 'ready'
  } catch { if (props.map.world.id === worldId && request === sceneRequest) sceneState.value = 'error' }
}
const menu = ref<string | null>(null)
const self = computed(() => props.map.actors.find(actor => actor.isSelf))
const location = computed(() => props.map.locations.find(place => place.id === self.value?.locationId))
const shops = computed(() => props.map.businesses.filter(shop => location.value && shop.locationId === location.value.id))
const people = computed(() => self.value?.locationId ? props.map.actors.filter(actor => !actor.isSelf && actor.kind === 'ai' && actor.locationId === self.value?.locationId) : [])
const atHome = computed(() => !!location.value && location.value.id === self.value?.homeLocationId)
watch(() => [props.map.world.id, self.value?.locationId], () => { sceneRequest++; menu.value = null; sceneState.value = 'idle'; sceneChoices.value = [] })
function goHomeControls() {
  const target = document.querySelector<HTMLElement>('[aria-label="一起生活"]')
  target?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  if (target) { target.tabIndex = -1; target.focus({ preventScroll: true }) }
}
function time(minutes: number) { return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}` }
</script>

<template>
  <section class="world-info-block" aria-label="此处可做的事">
    <h2 class="text-[13px] font-medium text-text-strong">此处可做的事</h2>
    <p v-if="!location" class="mt-1 text-[12px] text-muted">当前位置未知，暂时没有可用行动。</p>
    <template v-else>
      <div v-for="shop in shops" :key="shop.id" class="mt-2 text-[12px]">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span>{{ shop.name }} · {{ shop.open ? '营业中' : `未营业（${time(shop.openMinute)}–${time(shop.closeMinute)}）` }}</span>
          <button type="button" class="press min-h-11 rounded-lg bg-surface-3 px-3 text-accent" :aria-expanded="menu === shop.id" @click="menu = menu === shop.id ? null : shop.id">{{ menu === shop.id ? '收起菜单' : '看菜单' }}</button>
        </div>
        <div v-if="menu === shop.id">
          <p v-if="!shop.products.length" class="text-muted">暂无商品。</p>
          <WorldRepurchase v-for="product in shop.products" :key="product.id" :world-id="map.world.id" :business="shop" :currency="map.world.currency" :location-id="self?.locationId ?? null" :location-name="location.name" :balance="map.wallet?.balance ?? null" :product-id="product.id" />
        </div>
      </div>
      <div v-if="atHome" class="mt-2 text-[12px]">
        <button type="button" class="press min-h-11 rounded-lg bg-surface-3 px-3 text-accent" @click="goHomeControls">家居 / 布置</button>
        <p class="text-muted">前往一起生活面板查看家居与布置。</p>
      </div>
      <div v-for="person in people" :key="person.id" class="mt-2 text-[12px]">
        <p>{{ person.name }}在这里<span v-if="person.activityKind === 'working'"> · 当班中<template v-if="person.shiftEndsAt">，预计 {{ person.shiftEndsAt }} 下班</template></span></p>
        <p class="text-muted">在接入这座城的场景会话中，可以和 TA 聊天或提出一起散步；是否同行由对方回应。<template v-if="person.activityKind === 'working'">当班时 TA 需要留在岗位。</template></p>
        <button type="button" class="press min-h-11 rounded-lg bg-surface-3 px-3 text-accent" :disabled="sceneState === 'loading'" @click="chooseScene">选择场景会话</button>
      </div>
      <div v-if="people.length && sceneState === 'ready'" class="mt-1 text-[12px]">
        <p v-if="!sceneChoices.length" class="text-muted">没有接入这座城的会话。请先在会话设置中接入世界。</p>
        <button v-for="choice in sceneChoices" :key="choice.id" type="button" class="press mr-2 min-h-11 rounded-lg bg-surface-3 px-3 text-accent" @click="router.push(`/c/${choice.id}`)">{{ choice.title }}</button>
      </div>
      <p v-if="sceneState === 'error'" role="alert" class="text-[12px] text-muted">无法读取场景会话，请重试。</p>
      <p v-if="!shops.length && !atHome && !people.length" class="mt-1 text-[12px] text-muted">这里暂时没有可用行动。</p>
    </template>
  </section>
</template>
