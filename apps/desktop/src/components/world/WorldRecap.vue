<script setup lang="ts">
import { ref, watch } from 'vue'
import type { WorldMapView } from '@nenochat/shared'

const props = defineProps<{ map: WorldMapView | null; serverId: string | null; userId: string | null }>()
const lines = ref<Array<{ id: string; text: string; location: string | null }>>([])
let processedScope = ''

watch(() => [props.map, props.serverId, props.userId] as const, ([map, serverId, userId]) => {
  if (!map || !serverId || !userId || map.world.ownerId !== userId) {
    lines.value = []
    return
  }
  const scope = JSON.stringify([serverId, userId, map.world.id])
  if (scope === processedScope) return
  processedScope = scope
  lines.value = []
  const key = `nenochat.world.recap.${scope}`
  try {
    const raw = localStorage.getItem(key)
    const previous = raw === null ? null : Number(raw)
    const now = Date.now()
    if (previous !== null && Number.isFinite(previous) && previous > 0 && previous <= now) {
      lines.value = (map.recentEvents ?? [])
        .filter((event) => event.createdAt > previous && event.createdAt <= now && event.actorName && (event.kind === 'roam' || event.kind === 'commute'))
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 3)
        .map((event) => ({
          id: event.id,
          text: event.kind === 'roam' ? `${event.actorName}出门走了走` : `${event.actorName}去上班了`,
          location: map.locations?.find((place) => place.id === event.locationId)?.name ?? null,
        }))
    }
    // 不让设备时钟回拨或损坏的存储值把游标向后推进。
    const cursor = previous !== null && Number.isFinite(previous) && previous > 0 ? Math.max(previous, now) : now
    localStorage.setItem(key, String(cursor))
  } catch {
    // 存储不可用时无法可靠判断离开时间，不展示猜测结果。
    lines.value = []
  }
}, { immediate: true })
</script>

<template>
  <section v-if="lines.length" class="mb-3 rounded-xl bg-surface-2 px-3 py-2.5" aria-label="离开期间发生了什么">
    <h2 class="text-[12px] font-medium text-text-strong">离开期间发生了什么</h2>
    <ul class="mt-1.5 space-y-1">
      <li v-for="line in lines" :key="line.id" class="text-[12px] leading-relaxed text-muted">
        <details v-if="line.location">
          <summary class="cursor-pointer">{{ line.text }}</summary>
          <p class="pl-3">地点：{{ line.location }}</p>
        </details>
        <span v-else>{{ line.text }}</span>
      </li>
    </ul>
  </section>
</template>
