<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { WorldMapView } from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import { useWorldStore } from '@/stores/world'

/**
 * 只读的城市视图：看得到世界在怎么运转，但不在这里操作。
 * 移动、购买、找工作都回聊天里说，地图不做第二个入口。
 */
const route = useRoute()
const router = useRouter()
const world = useWorldStore()

const worldId = computed(() => String(route.params.worldId ?? ''))
const map = computed<WorldMapView | null>(() => world.mapOf(worldId.value))
const loading = ref(false)

/** 地点 → 中心坐标：人物圆点按所在地点摆在其中心 */
function centerOf(locationId: string | null): { x: number; y: number } | null {
  if (!locationId || !map.value) return null
  const location = map.value.locations.find((row) => row.id === locationId)
  if (!location) return null
  return { x: location.x + location.w / 2, y: location.y + location.h / 2 }
}

/** 同一地点的人横向排开，避免圆点叠在一起 */
const dots = computed(() => {
  const groups = new Map<string, WorldMapView['actors']>()
  for (const actor of map.value?.actors ?? []) {
    const key = actor.locationId ?? 'nowhere'
    const list = groups.get(key) ?? []
    list.push(actor)
    groups.set(key, list)
  }

  const out: Array<{ id: string; name: string; x: number; y: number; self: boolean; kind: string }> = []
  for (const [locationId, actors] of groups) {
    const center = locationId === 'nowhere' ? null : centerOf(locationId)
    if (!center) continue
    const step = 26
    const startX = center.x - ((actors.length - 1) * step) / 2
    actors.forEach((actor, index) => {
      out.push({
        id: actor.id,
        name: actor.name,
        x: startX + index * step,
        y: center.y,
        self: actor.isSelf,
        kind: actor.kind,
      })
    })
  }
  return out
})

const selfActor = computed(() => map.value?.actors.find((row) => row.isSelf) ?? null)
const businesses = computed(() => map.value?.businesses ?? [])
const mySchedule = computed(() => world.schedule[worldId.value] ?? [])
const mySessions = computed(() => world.sessions[worldId.value] ?? [])
const jobs = computed(() => world.jobs[worldId.value] ?? [])

onMounted(async () => {
  loading.value = true
  try {
    await world.loadMap(worldId.value)
    await Promise.all([
      world.loadInventory(worldId.value),
      world.loadTransactions(worldId.value),
      world.loadJobs(worldId.value),
      world.loadSchedule(worldId.value, map.value?.selfActorId ?? undefined),
    ])
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <header
      class="flex h-14 shrink-0 items-center gap-2 bg-surface px-3"
      data-tauri-drag-region
    >
      <button
        type="button"
        class="rounded-md p-1.5 text-muted transition-colors hover:bg-surface-2"
        title="返回"
        @click="router.back()"
      >
        <Icon name="arrowLeft" :size="20" />
      </button>
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-[14px] font-semibold text-text-strong">
          {{ map?.world.name ?? '城市' }}
        </h1>
        <p v-if="map" class="truncate text-[11px] text-muted">{{ map.clock.label }}</p>
      </div>
    </header>

    <div v-if="loading && !map" class="flex flex-1 items-center justify-center text-[12px] text-muted">
      正在读取城市…
    </div>

    <div v-else-if="!map" class="flex flex-1 items-center justify-center text-[12px] text-muted">
      这个世界不存在或已被删除
    </div>

    <div v-else class="scroll-area min-h-0 flex-1 overflow-y-auto px-3 py-3">
      <div class="mx-auto flex max-w-[960px] flex-col gap-3">
        <!-- 地图：地点方块 + 人物圆点，一律只读 -->
        <svg
          :viewBox="'0 0 1000 860'"
          class="w-full rounded-xl bg-surface-2"
          role="img"
          aria-label="城市地图"
        >
          <g v-for="location in map.locations" :key="location.id">
            <rect
              :x="location.x"
              :y="location.y"
              :width="location.w"
              :height="location.h"
              rx="10"
              class="fill-surface-3"
              :class="selfActor?.locationId === location.id ? 'stroke-[3] stroke-accent' : 'stroke-none'"
            />
            <text
              :x="location.x + 12"
              :y="location.y + 24"
              class="fill-text text-[15px]"
              style="font-weight: 600"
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
              class="text-[12px]"
              :class="business.open ? 'fill-text' : 'fill-muted'"
            >
              {{ business.open ? '营业中' : '未营业' }}
            </text>
          </g>

          <g v-for="dot in dots" :key="dot.id">
            <circle
              :cx="dot.x"
              :cy="dot.y"
              :r="dot.self ? 9 : 7"
              :class="dot.self ? 'fill-accent' : dot.kind === 'npc' ? 'fill-text' : 'fill-muted'"
            />
            <text
              :x="dot.x"
              :y="dot.y + 26"
              text-anchor="middle"
              class="fill-text text-[12px]"
              :style="dot.self ? 'font-weight:600' : ''"
            >
              {{ dot.name }}
            </text>
          </g>
        </svg>

        <!-- 自己的状态 -->
        <section v-if="selfActor" class="rounded-xl bg-surface-2 px-3 py-2.5">
          <div class="flex items-baseline justify-between gap-2">
            <p class="text-[13px] font-medium text-text-strong">你</p>
            <p class="text-[11px] text-muted">{{ selfActor.locationName ?? '不在任何地点' }}</p>
          </div>
          <p class="mt-1 text-[12px] text-muted">{{ selfActor.activity || '没什么特别的事' }}</p>
          <div class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-text">
            <span v-if="map.wallet">余额 {{ map.wallet.balance }} {{ map.world.currency }}</span>
            <span v-if="map.wallet">今天收入 {{ map.wallet.todayIncome }}</span>
            <span v-if="selfActor.jobTitle">
              {{ selfActor.jobBusinessName }}·{{ selfActor.jobTitle }}
            </span>
          </div>
        </section>

        <!-- 排班与工资：作息是确定的，工资按在岗分钟结算 -->
        <section v-if="mySchedule.length > 0 || mySessions.length > 0" class="rounded-xl bg-surface-2 px-3 py-2.5">
          <p class="text-[13px] font-medium text-text-strong">工作</p>
          <ul v-if="mySchedule.length > 0" class="mt-1 flex flex-col gap-1">
            <li v-for="shift in mySchedule" :key="shift.shiftId" class="text-[12px] text-text">
              {{ shift.businessName }}·{{ shift.title }}
              <span class="text-muted">{{ shift.text }}，时薪 {{ shift.hourlyWage }}</span>
            </li>
          </ul>
          <ul v-if="mySessions.length > 0" class="mt-1.5 flex flex-col gap-1">
            <li v-for="session in mySessions.slice(0, 4)" :key="session.id" class="text-[12px] text-muted">
              {{ session.dayKey }}
              <template v-if="session.status === 'closed'">
                在岗 {{ session.minutes }} 分钟，结算 {{ session.wage }}
              </template>
              <template v-else>当班中</template>
            </li>
          </ul>
        </section>

        <!-- 招聘板：聊天里说「我想找份工作」就走这条路 -->
        <section v-if="jobs.length > 0" class="rounded-xl bg-surface-2 px-3 py-2.5">
          <p class="text-[13px] font-medium text-text-strong">在招的岗位</p>
          <ul class="mt-1 flex flex-col gap-1">
            <li
              v-for="job in jobs.filter((row) => row.hasVacancy)"
              :key="job.id"
              class="flex items-baseline justify-between gap-3 text-[12px]"
            >
              <span class="text-text">{{ job.businessName }}·{{ job.title }}</span>
              <span class="text-muted">时薪 {{ job.hourlyWage }} · {{ job.shiftText }}</span>
            </li>
          </ul>
          <p v-if="jobs.every((row) => !row.hasVacancy)" class="mt-1 text-[12px] text-muted">
            目前没有空岗位
          </p>
        </section>

        <!-- 店铺与商品：价格与库存都来自数据库 -->
        <section
          v-for="business in businesses"
          :key="business.id"
          class="rounded-xl bg-surface-2 px-3 py-2.5"
        >
          <div class="flex items-baseline justify-between gap-2">
            <p class="text-[13px] font-medium text-text-strong">{{ business.name }}</p>
            <p class="text-[11px] text-muted">
              {{ business.open ? '营业中' : '未营业' }}
            </p>
          </div>
          <p class="mt-0.5 text-[12px] text-muted">{{ business.description }}</p>
          <ul class="mt-1.5 flex flex-col gap-1">
            <li
              v-for="product in business.products"
              :key="product.id"
              class="flex items-baseline justify-between gap-3 text-[12px]"
            >
              <span class="text-text">{{ product.name }}</span>
              <span class="text-muted">
                {{ product.price }} {{ map.world.currency }}
                <template v-if="product.stock !== null"> · 剩 {{ product.stock }}</template>
              </span>
            </li>
          </ul>
        </section>

        <!-- 最近发生的事 -->
        <section v-if="map.recentEvents.length > 0" class="rounded-xl bg-surface-2 px-3 py-2.5">
          <p class="text-[13px] font-medium text-text-strong">最近</p>
          <ul class="mt-1 flex flex-col gap-1">
            <li v-for="event in map.recentEvents" :key="event.id" class="text-[12px] text-muted">
              {{ event.summary }}
            </li>
          </ul>
        </section>

        <p class="px-1 pb-2 text-[11px] text-muted">
          这是观察视图。想做什么回聊天里说，比如「去便利店上班」或「来杯拿铁」。
        </p>
      </div>
    </div>
  </div>
</template>
