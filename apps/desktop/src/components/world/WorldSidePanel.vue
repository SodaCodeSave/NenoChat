<script setup lang="ts">
import { computed } from 'vue'
import type { WorldMapView } from '@nenochat/shared'
import WorldRepurchase from './WorldRepurchase.vue'

/**
 * 城市观察面的信息栏：工作、招聘、店铺、最近事件。
 * 只读——想做点什么回聊天里说，这里不提供第二个操作入口。
 */
const props = defineProps<{
  map: WorldMapView
  schedule: Array<{ shiftId: string; title: string; businessName: string; text: string; hourlyWage: number }>
  sessions: Array<{ id: string; dayKey: string; minutes: number | null; wage: number | null; status: string }>
  jobs: Array<{
    id: string
    title: string
    businessName: string
    hourlyWage: number
    shiftText: string
    hasVacancy: boolean
    openings: number
    hired: number
  }>
}>()

const currency = computed(() => props.map.world.currency)
const selfLocation = computed(() => props.map.actors.find((actor) => actor.isSelf)?.locationId ?? null)
const vacancies = computed(() => props.jobs.filter((row) => row.hasVacancy))
const businesses = computed(() => props.map.businesses)

/** 镇上的人：自己所在的地点排前面，其余按名字排 */
const selfLocationId = computed(() => props.map.actors.find((row) => row.isSelf)?.locationId ?? null)
const people = computed(() =>
  props.map.actors
    .filter((row) => !row.isSelf)
    .sort(
      (a, b) =>
        Number(b.locationId !== null && b.locationId === selfLocationId.value) -
          Number(a.locationId !== null && a.locationId === selfLocationId.value) ||
        a.name.localeCompare(b.name, 'zh'),
    ),
)
</script>

<template>
  <div class="flex flex-col gap-2.5">
    <!-- 镇上的人：谁也不许凭空出现，位置和活动都由服务端推导 -->
    <section v-if="people.length > 0" class="panel-stagger rounded-xl bg-surface-2 px-3 py-2.5" :style="{ '--panel-index': 0 }">
      <p class="text-[13px] font-medium text-text-strong">镇上的人</p>
      <ul class="mt-1 flex flex-col gap-1">
        <li
          v-for="person in people.slice(0, 8)"
          :key="person.id"
          class="flex items-baseline justify-between gap-3 text-[12px]"
        >
          <span class="truncate text-text">
            {{ person.name }}
            <span class="text-muted">{{ person.role }}</span>
          </span>
          <span class="shrink-0 text-muted">
            {{ person.locationName ?? '不在镇上' }}
            <template v-if="person.activity"> · {{ person.activity }}</template>
          </span>
        </li>
      </ul>
    </section>

    <!-- 工作：作息是确定的，工资按整班结算，提前下班按在岗分钟 -->
    <section v-if="schedule.length > 0 || sessions.length > 0" class="panel-stagger rounded-xl bg-surface-2 px-3 py-2.5" :style="{ '--panel-index': 1 }">
      <p class="text-[13px] font-medium text-text-strong">工作</p>
      <ul v-if="schedule.length > 0" class="mt-1 flex flex-col gap-1">
        <li v-for="shift in schedule" :key="shift.shiftId" class="text-[12px] leading-relaxed text-text">
          {{ shift.businessName }}·{{ shift.title }}
          <span class="text-muted">{{ shift.text }}，时薪 {{ shift.hourlyWage }}</span>
        </li>
      </ul>
      <ul v-if="sessions.length > 0" class="mt-1.5 flex flex-col gap-1">
        <li v-for="session in sessions.slice(0, 4)" :key="session.id" class="text-[12px] text-muted">
          {{ session.dayKey }}
          <template v-if="session.status === 'closed'">
            在岗 {{ session.minutes }} 分钟，结算 {{ session.wage }}
          </template>
          <template v-else-if="session.status === 'paused'">暂时离开，账还没结</template>
          <template v-else>当班中</template>
        </li>
      </ul>
    </section>

    <!-- 招聘板：聊天里说「我想找份工作」就走这条路 -->
    <section v-if="jobs.length > 0" class="panel-stagger rounded-xl bg-surface-2 px-3 py-2.5" :style="{ '--panel-index': 2 }">
      <p class="text-[13px] font-medium text-text-strong">在招的岗位</p>
      <ul class="mt-1 flex flex-col gap-1">
        <li
          v-for="job in vacancies"
          :key="job.id"
          class="flex items-baseline justify-between gap-3 text-[12px]"
        >
          <span class="truncate text-text">{{ job.businessName }}·{{ job.title }}</span>
          <span class="shrink-0 text-muted">时薪 {{ job.hourlyWage }} · 还招 {{ job.openings - job.hired }}</span>
        </li>
      </ul>
      <p v-if="vacancies.length === 0" class="mt-1 text-[12px] text-muted">目前没有空岗位</p>
    </section>

    <!-- 店铺与商品：价格与库存都来自数据库 -->
    <section
      v-for="(business, businessIndex) in businesses"
      :key="business.id"
      class="panel-stagger rounded-xl bg-surface-2 px-3 py-2.5"
      :style="{ '--panel-index': 3 + businessIndex }"
    >
      <div class="flex items-baseline justify-between gap-2">
        <p class="truncate text-[13px] font-medium text-text-strong">{{ business.name }}</p>
        <p class="shrink-0 text-[11px]" :class="business.open ? 'text-success' : 'text-muted'">
          {{ business.open ? '营业中' : '未营业' }}
        </p>
      </div>
      <p class="mt-0.5 text-[12px] leading-relaxed text-muted">{{ business.description }}</p>
      <ul class="mt-1.5 flex flex-col gap-1">
        <li
          v-for="product in business.products"
          :key="product.id"
          class="flex items-baseline justify-between gap-3 text-[12px]"
        >
          <span class="truncate text-text">
            {{ product.name }}
            <span v-if="product.stock === 0" class="text-muted">（售罄）</span>
          </span>
          <span class="shrink-0 text-muted">
            {{ product.price }} {{ currency }}
            <template v-if="product.stock !== null"> · 剩 {{ product.stock }}</template>
          </span>
        </li>
      </ul>
      <WorldRepurchase v-if="business.lastPurchaseProductId" :world-id="map.world.id" :business="business" :currency="currency" :location-id="selfLocation" :balance="map.wallet?.balance ?? null" />
    </section>

    <!-- 最近发生的事 -->
    <section v-if="map.recentEvents.length > 0" class="panel-stagger rounded-xl bg-surface-2 px-3 py-2.5" :style="{ '--panel-index': 4 + businesses.length }">
      <p class="text-[13px] font-medium text-text-strong">最近</p>
      <ul class="mt-1 flex flex-col gap-1">
        <li v-for="event in map.recentEvents" :key="event.id" class="text-[12px] leading-relaxed text-muted">
          {{ event.summary }}
        </li>
      </ul>
    </section>

    <p class="px-1 text-[11px] leading-relaxed text-muted">
      这是观察视图。想做什么回聊天里说，比如「去便利店上班」或「来杯拿铁」。
    </p>
  </div>
</template>
