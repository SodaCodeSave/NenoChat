<script setup lang="ts">
import WorldFirstDay from '@/components/world/WorldFirstDay.vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { WorldMapView } from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import Avatar from '@/components/ui/Avatar.vue'
import WorldSidePanel from '@/components/world/WorldSidePanel.vue'
import WorldContextActions from '@/components/world/WorldContextActions.vue'
import WorldProperties from '@/components/world/WorldProperties.vue'
import WorldHousing from '@/components/world/WorldHousing.vue'
import WorldRecap from '@/components/world/WorldRecap.vue'
import { useAuthStore } from '@/stores/auth'
import { useServersStore } from '@/stores/servers'
import WorldInventory from '@/components/world/WorldInventory.vue'
import WorldHousehold from '@/components/world/WorldHousehold.vue'
import WorldClockControls from '@/components/world/WorldClockControls.vue'
import WorldAppointments from '@/components/world/WorldAppointments.vue'
import WorldAgreements from '@/components/world/WorldAgreements.vue'
import { useWorldStore } from '@/stores/world'
import { cameraFor, cameraTransform } from './world-camera'
import { rememberMapSelection, restoreMapSelection } from './world-map-selection'
import { layoutActors } from './world-actor-layout'

/**
 * 只读的城市视图：看得到世界在怎么运转，但不在这里操作。
 * 地图提供经用户确认的找人移动，其他日常行动也可在聊天中发起。
 */
const route = useRoute()
const router = useRouter()
const world = useWorldStore()
const auth = useAuthStore()
const servers = useServersStore()
const mountedServerId = servers.currentId
const mountedUserId = auth.user?.id ?? null
const recapSnapshot = ref<WorldMapView | null>(null)
const mobileDetailsOpen = ref(false)

const worldId = computed(() => String(route.params.worldId ?? ''))
const map = computed<WorldMapView | null>(() => world.mapOf(worldId.value))
const loading = ref(false)
const refreshing = ref(false)
let request = 0
let restoreOnLoad = true
const errors = ref({ inventory: false, transactions: false, jobs: false, schedule: false })

/** 地点 → 中心坐标：人物圆点按所在地点摆在其中心 */
function centerOf(locationId: string | null): { x: number; y: number } | null {
  if (!locationId || !map.value) return null
  const location = map.value.locations.find((row) => row.id === locationId)
  if (!location) return null
  return { x: location.x + location.w / 2, y: location.y + location.h / 2 }
}

/** 同一地点的人横向排开，避免圆点叠在一起；刚出现的人物标成 fresh 播一次入场 */
const seenDots = new Set<string>()
const dots = computed(() => {
  const groups = new Map<string, WorldMapView['actors']>()
  for (const actor of map.value?.actors ?? []) {
    const key = actor.locationId ?? 'nowhere'
    const list = groups.get(key) ?? []
    list.push(actor)
    groups.set(key, list)
  }

  const out: Array<{
    id: string
    name: string
    avatarUrl?: string | null
    x: number
    y: number
    self: boolean
    kind: string
    fresh: boolean
    delay: number
  }> = []
  for (const [locationId, actors] of groups) {
    const center = locationId === 'nowhere' ? null : centerOf(locationId)
    if (!center) continue
    const location = map.value!.locations.find((row) => row.id === locationId)!
    const layout = layoutActors(actors, location)
    layout.markers.forEach(({ actor, x, y }, index) => {
      out.push({
        id: actor.id, name: actor.name, avatarUrl: actor.avatarUrl, x, y,
        self: actor.isSelf, kind: actor.kind, fresh: !seenDots.has(actor.id),
        delay: Math.min(index * 24, 240),
      })
    })
  }
  for (const dot of out) seenDots.add(dot.id)
  return out
})

/** 选中的地点：镜头推近看它，再点一次或点空白处退回全景 */
const selectedActorId = ref<string | null>(null)
const selectedActor = computed(() => map.value?.actors.find((row) => row.id === selectedActorId.value) ?? null)
watch(selectedActorId, (id) => { if (id) mobileDetailsOpen.value = true })
const selectedId = ref<string | null>(null)
const selectedLocation = computed(
  () => map.value?.locations.find((row) => row.id === selectedId.value) ?? null,
)
const camera = computed(() => cameraFor(selectedLocation.value))
const cameraStyle = computed(() => ({ transform: cameraTransform(camera.value) }))
function toggleLocation(id: string): void {
  selectedId.value = selectedId.value === id ? null : id
}

watch(
  worldId,
  () => {
    selectedId.value = null
    selectedActorId.value = null
  },
)

const selfActor = computed(() => map.value?.actors.find((row) => row.isSelf) ?? null)
const actorDestination = computed(() => {
  const id = selectedActor.value?.locationId
  if (!id || !selfActor.value || id === selfActor.value.locationId) return null
  return map.value?.locations.find((location) => location.id === id) ?? null
})
const pendingVisit = ref<string | null>(null)
const visitBusy = ref(false)
const visitError = ref('')
const pendingVisitLocation = computed(() => map.value?.locations.find((row) => row.id === pendingVisit.value) ?? null)
watch([worldId, selectedId], ([, id]) => {
  if (pendingVisit.value !== id) pendingVisit.value = null
  visitError.value = ''
})
function previewVisit(): void {
  if (!actorDestination.value) return
  selectedId.value = actorDestination.value.id
  pendingVisit.value = actorDestination.value.id
  selectedActorId.value = null
}
async function confirmVisit(): Promise<void> {
  const target = pendingVisitLocation.value
  const id = worldId.value
  if (!target || visitBusy.value) return
  visitBusy.value = true
  visitError.value = ''
  try {
    const moved = await world.move(id, target.id)
    if (id !== worldId.value || pendingVisit.value !== target.id) return
    if (moved) pendingVisit.value = null
    else visitError.value = '暂时无法前往，请重试。'
  } finally {
    visitBusy.value = false
  }
}
const firstDayActorId = computed(() => typeof route.query.visit === 'string'
  ? map.value?.actors.find(actor => actor.id === route.query.visit && actor.kind === 'ai')?.id ?? null
  : null)
function visitFirstDayActor(id: string): void {
  if (!map.value?.actors.some(actor => actor.id === id && actor.kind === 'ai')) return
  selectedActorId.value = id
  previewVisit()
}

const businesses = computed(() => map.value?.businesses ?? [])
const mySchedule = computed(() => world.schedule[worldId.value] ?? [])
const mySessions = computed(() => world.sessions[worldId.value] ?? [])
const jobs = computed(() => world.jobs[worldId.value] ?? [])
const openCount = computed(() => businesses.value.filter((row) => row.open).length)
const working = computed(() => selfActor.value?.activityKind === 'working')

async function load(): Promise<void> {
  const id = worldId.value
  const server = servers.currentId
  const user = auth.user?.id
  const token = ++request
  const current = () => token === request && id === worldId.value && server === servers.currentId && user === auth.user?.id
  loading.value = true
  refreshing.value = true
  const snapshot = await world.loadMap(id, current)
  if (!current()) return
  if (snapshot) {
    recapSnapshot.value = snapshot
    if (restoreOnLoad && selectedId.value === null) {
      selectedId.value = restoreMapSelection({ serverId: server, userId: user ?? null, worldId: id, ownerId: snapshot.world.ownerId }, snapshot.locations.map(location => location.id))
    }
    restoreOnLoad = false
  }
  loading.value = false
  refreshing.value = false
  const tasks = [
    ['inventory', () => world.loadInventory(id, current)],
    ['transactions', () => world.loadTransactions(id, current)],
    ['jobs', () => world.loadJobs(id, current)],
    ['schedule', () => world.loadSchedule(id, snapshot?.selfActorId ?? undefined, current)],
  ] as const
  await Promise.allSettled(tasks.map(async ([key, run]) => {
    try {
      const ok = await run()
      if (current()) errors.value[key] = !ok
    } catch {
      if (current()) errors.value[key] = true
    }
  }))
}

function refresh(): void { void load() }

onMounted(() => {
  void load()
  window.addEventListener('focus', onFocus)
})

onBeforeUnmount(() => {
  const snapshot = map.value
  if (snapshot && mountedServerId === servers.currentId && mountedUserId === (auth.user?.id ?? null)) {
    rememberMapSelection({ serverId: mountedServerId, userId: mountedUserId, worldId: worldId.value, ownerId: snapshot.world.ownerId }, selectedId.value)
  }
  request++
  window.removeEventListener('focus', onFocus)
})

function onFocus(): void {
  if (document.visibilityState !== 'hidden') refresh()
}

watch([worldId, () => servers.currentId, () => auth.user?.id], ([, server, user], [, oldServer, oldUser]) => {
  recapSnapshot.value = null
  restoreOnLoad = true
  errors.value = { inventory: false, transactions: false, jobs: false, schedule: false }
  if (server !== oldServer || user !== oldUser) {
    world.maps = {}
    world.mapFailures = {}
    world.inventory = {}
    world.transactions = {}
    world.jobs = {}
    world.schedule = {}
    world.sessions = {}
  }
  void load()
}, { flush: 'sync' })
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <header class="flex h-12 shrink-0 items-center gap-2 bg-surface px-3" data-tauri-drag-region>
      <button
        type="button"
        class="press rounded-md p-1.5 text-muted transition-colors hover:bg-surface-2"
        title="返回"
        @click="router.back()"
      >
        <Icon name="arrowLeft" :size="20" />
      </button>
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-[16px] font-semibold text-text-strong">
          {{ map?.world.name ?? '城市' }}
        </h1>
        <p v-if="map" class="truncate text-[11px] text-muted">
          {{ openCount }} 家营业中
        </p>
      </div>
      <WorldClockControls v-if="map" :key="worldId" :world-id="worldId" :fallback-time="map.clock.hhmm" @changed="refresh" />
      <button
        type="button"
        class="press rounded-md p-1.5 text-muted transition-colors hover:bg-surface-2"
        title="编辑这座城"
        @click="router.push(`/world/${worldId}/edit`)"
      >
        <Icon name="edit" :size="16" />
      </button>
      <button
        type="button"
        class="press rounded-md p-1.5 text-muted transition-colors hover:bg-surface-2 disabled:opacity-40"
        title="重新读取城市状态"
        :disabled="refreshing"
        @click="refresh"
      >
        <Icon name="refresh" :size="17" />
      </button>
    </header>

    <div v-if="loading && !map" class="flex flex-1 items-center justify-center text-[12px] text-muted">
      正在读取城市…
    </div>

    <div v-else-if="!map" class="flex flex-1 flex-col items-center justify-center gap-3 text-[12px] text-muted">
      <span>这个世界不存在或已被删除</span>
      <button
        type="button"
        class="press rounded-lg bg-surface-2 px-3 py-1.5 text-[12px] text-text transition-colors hover:bg-surface-3"
        @click="router.push('/world')"
      >
        回到世界列表
      </button>
    </div>

    <!-- 单页布局：左边地图一屏看全，右边信息栏自己滚动 -->
    <div v-else class="flex min-h-0 flex-1 flex-col lg:flex-row">
      <section class="flex min-h-0 shrink-0 basis-[45vh] flex-col lg:flex-1 lg:basis-auto">
        <div class="min-h-0 flex-1 p-2">
          <div class="relative mx-auto h-full w-full max-w-[900px] rounded-xl bg-surface-2 p-0.5">
            <!-- 地图：地点方块 + 人物圆点，一律只读；点地点推近镜头看它 -->
            <svg
              viewBox="0 0 1000 860"
              class="h-full w-full"
              role="img"
              aria-label="城市地图"
              preserveAspectRatio="xMidYMid meet"
              @click="selectedId = null"
            >
              <g class="map-camera" :style="cameraStyle">
              <g
                v-for="location in map.locations"
                :key="location.id"
                class="cursor-pointer"
                @click.stop="toggleLocation(location.id)"
              >
                <title>{{ location.name }}</title>
                <rect
                  :x="location.x"
                  :y="location.y"
                  :width="location.w"
                  :height="location.h"
                  rx="10"
                  class="map-location fill-surface-3"
                  :style="{
                    stroke:
                      selfActor?.locationId === location.id || selectedId === location.id
                        ? 'var(--accent)'
                        : 'transparent',
                    strokeWidth: 3,
                  }"
                />
                <text
                  :x="location.x + 12"
                  :y="location.y + 24"
                  class="fill-text text-[15px] font-semibold"
                >
                  {{ location.name }}
                </text>
                <text :x="location.x + 12" :y="location.y + 44" class="fill-muted text-[12px]">
                  {{ location.kind === 'home' ? '住处' : location.kind === 'public' ? '公共区域' : '店铺' }}
                </text>
              </g>

              <!-- 营业状态：每家店一个角标，避免把商品全画在地图上 -->
              <g v-for="business in businesses" :key="business.id">
                <text
                  :x="(map.locations.find((row) => row.id === business.locationId)?.x ?? 0) + 12"
                  :y="(map.locations.find((row) => row.id === business.locationId)?.y ?? 0) + 66"
                  class="map-status text-[12px]"
                  :class="business.open ? 'fill-text' : 'fill-muted'"
                >
                  {{ business.open ? '营业中' : '未营业' }}
                </text>
              </g>

              <text v-for="location in map.locations.filter(l => map!.actors.filter(a => a.locationId === l.id).length > layoutActors(map!.actors.filter(a => a.locationId === l.id), l).markers.length)" :key="`count-${location.id}`" :x="location.x + location.w / 2" :y="Math.max(48, Math.min(842, location.y + location.h / 2 + 52))" text-anchor="middle" class="fill-text text-[12px]">共 {{ map.actors.filter(a => a.locationId === location.id).length }} 人，完整名单见镇上的人</text>

              <g
                v-for="dot in dots"
                :key="dot.id"
                class="map-dot cursor-pointer"
                role="button"
                tabindex="0"
                :aria-label="`查看${dot.name}的信息`"
                @click.stop="selectedActorId = dot.id"
                @keydown.enter.stop.prevent="selectedActorId = dot.id"
                @keydown.space.stop.prevent="selectedActorId = dot.id"
                :class="{ 'map-dot-in': dot.fresh }"
                :style="{
                  transform: `translate(${dot.x}px, ${dot.y}px)`,
                  animationDelay: dot.fresh ? `${dot.delay}ms` : undefined,
                }"
              >
                <circle r="24" fill="transparent" />
                <circle v-if="dot.self" r="21" fill="var(--accent)" />
                <foreignObject x="-18" y="-18" width="36" height="36">
                  <Avatar :name="dot.name" :src="dot.avatarUrl" :seed="dot.id" :size="36" />
                </foreignObject>
                <text
                  :x="0"
                  :y="34"
                  text-anchor="middle"
                  class="fill-text text-[12px]"
                  :style="dot.self ? 'font-weight:600' : ''"
                >
                  {{ dot.name }}
                </text>
              </g>
              </g>
            </svg>

            <button
              v-if="selectedId"
              type="button"
              class="press absolute top-3 right-3 rounded-lg bg-raised px-2.5 py-1 text-[12px] text-text shadow-[var(--shadow-soft)] transition-colors hover:bg-surface-2"
              @click="selectedId = null"
            >
              回到全景
            </button>
          </div>
        </div>
      </section>

      <button
        type="button"
        class="min-h-12 shrink-0 border-t border-line px-4 text-left text-[13px] text-text lg:hidden"
        :aria-expanded="mobileDetailsOpen"
        aria-controls="world-details"
        @click="mobileDetailsOpen = !mobileDetailsOpen"
      >
        {{ mobileDetailsOpen ? '收起城市详情' : '查看城市详情' }}
      </button>
      <aside
        class="flex min-h-0 flex-1 flex-col border-t border-line lg:w-[340px] lg:flex-none lg:border-t-0 lg:border-l xl:w-[560px]"

      >
        <!-- 状态块固定在滚动区外：滚动信息流时「我在哪、我有多少钱」始终可见 -->
        <div :class="mobileDetailsOpen ? 'shrink-0' : 'hidden lg:block lg:shrink-0'">
          <section v-if="selectedActor" class="world-info-block" aria-label="人物信息">
            <div class="flex items-center justify-between gap-2">
              <h2 class="text-[13px] font-medium text-text-strong">{{ selectedActor.name }}</h2>
              <button type="button" class="min-h-11 min-w-11 text-[12px] text-muted" aria-label="关闭人物信息" @click="selectedActorId = null">关闭</button>
            </div>
            <p class="text-[12px] text-text">地点：{{ selectedActor.locationName ?? '未知' }}</p>
            <p v-if="selectedActor.shiftEndsAt" class="mt-0.5 text-[12px] text-muted">预计 {{ selectedActor.shiftEndsAt }} 下班（世界时间）</p>
            <p v-if="selectedActor.activity" class="mt-0.5 text-[12px] text-muted">活动：{{ selectedActor.activity }}</p>
            <button v-if="actorDestination" type="button" class="press mt-1.5 rounded-lg bg-surface-3 px-3 py-1.5 text-[12px] text-text" @click="previewVisit">去找 TA</button>
          </section>
          <section v-if="pendingVisitLocation" class="world-info-block" aria-label="确认前往">
            <p class="text-[12px] text-text">前往 {{ pendingVisitLocation.name }}？</p>
            <div class="mt-1 flex flex-wrap gap-2">
              <button type="button" class="press min-h-11 rounded-lg bg-accent-soft px-3 py-1.5 text-[12px] text-accent" :disabled="visitBusy" @click="confirmVisit">确认出发</button>
              <button type="button" class="press min-h-11 rounded-lg px-3 py-1.5 text-[12px] text-muted" :disabled="visitBusy" @click="pendingVisit = null">取消</button>
            </div>
            <p v-if="visitError" role="alert" class="text-xs">{{ visitError }}</p>
          </section>
          <div v-if="selfActor" class="world-info-block">
            <div class="flex items-baseline justify-between gap-2">
              <p class="flex items-center gap-1.5 text-[13px] font-medium text-text-strong">
                你
                <span v-if="working" class="rounded bg-selected px-1 text-[10px] font-normal text-accent">
                  当班中
                </span>
              </p>
              <p class="truncate text-[11px] text-muted">{{ selfActor.locationName ?? '不在任何地点' }}</p>
            </div>
            <p class="mt-0.5 text-[12px] leading-relaxed text-muted">
              {{ selfActor.activity || '没什么特别的事' }}
            </p>
            <div class="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] text-text">
              <span v-if="map.wallet">余额 {{ map.wallet.balance }} {{ map.world.currency }}</span>
              <span v-if="map.wallet">今天收入 {{ map.wallet.todayIncome }}</span>
              <span v-if="selfActor.jobTitle">{{ selfActor.jobBusinessName }}·{{ selfActor.jobTitle }}</span>
            </div>
          </div>
        </div>

        <div class="scroll-area min-h-0 flex-1 overflow-y-auto">
          <p v-if="world.mapFailures?.[worldId]" class="world-info-block text-[12px] text-muted" role="alert">刷新失败，正在显示上次的地图。 <button type="button" class="min-h-11 text-accent" @click="refresh">重试</button></p>
          <WorldContextActions :map="map" />
          <WorldFirstDay :map="map" :server-id="servers.currentId" :user-id="auth.user?.id ?? null" :focus-actor-id="firstDayActorId" :transactions="world.transactions[worldId] ?? []" @visit="visitFirstDayActor" @locate="selectedId = $event" />
          <div id="world-details" class="columns-1 xl:columns-2 xl:gap-3 [&>*]:break-inside-avoid" :class="mobileDetailsOpen ? '' : 'hidden lg:block'">
            <WorldRecap :map="recapSnapshot" :server-id="servers.currentId" :user-id="auth.user?.id ?? null" />
            <WorldProperties :map="map" @changed="refresh" />
            <WorldHousing :map="map" @changed="refresh" />
            <div v-if="errors.inventory" role="alert" class="world-info-block text-xs text-muted">物品读取失败 <button type="button" class="text-accent" @click="refresh">重试</button></div>
            <WorldHousehold :map="map" :items="world.inventory[worldId] ?? []" @changed="refresh" />
            <WorldInventory :world-id="worldId" :map="map" :items="world.inventory[worldId] ?? []" @changed="refresh" />
            <WorldAppointments :world-id="worldId" :actors="map?.actors.filter(actor => actor.kind === 'ai') ?? []" />
            <WorldAgreements :world-id="worldId" :actors="map?.actors.filter(actor => actor.kind === 'ai') ?? []" />
            <div v-if="errors.transactions || errors.jobs || errors.schedule" role="alert" class="world-info-block text-xs text-muted">{{ [errors.transactions && '交易', errors.jobs && '工作', errors.schedule && '排班'].filter(Boolean).join('、') }}读取失败 <button type="button" class="text-accent" @click="refresh">重试</button></div>
            <WorldSidePanel :map="map" :schedule="mySchedule" :sessions="mySessions" :jobs="jobs" />
          </div>
        </div>
      </aside>
    </div>
  </div>
</template>
