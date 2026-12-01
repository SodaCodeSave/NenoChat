<script setup lang="ts">
import { computed } from 'vue'
import type { ConnectorActionMeta } from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import SvgIcon from '@/components/ui/SvgIcon.vue'
import { connectorPresetOf } from '@/config/connectors'

const props = defineProps<{
  /** 正在执行的连接器动作 */
  liveConnector?: ConnectorActionMeta['kind'] | null
  /** 正在调用的工具名 */
  liveTool?: string | null
}>()

type ActionView = {
  title: string
  source?: string
  name?: 'search' | 'globe' | 'sparkles'
}

const bilibiliIcon = connectorPresetOf('bilibili')?.icon ?? null
const heweatherIcon = connectorPresetOf('heweather')?.icon ?? null

/** 波浪条的高度分布：中间高、两边低 */
const barHeights = [7, 13, 19, 13, 7]

/** 实时动作映射到波浪条旁的角标，没有动作时不显示 */
const action = computed<ActionView | null>(() => {
  if (props.liveTool) {
    return { title: `正在调用工具 ${props.liveTool}`, name: 'sparkles' }
  }
  switch (props.liveConnector) {
    case 'web_search':
      return { title: '正在联网搜索', name: 'search' }
    case 'fetch':
      return { title: '正在阅读网页', name: 'globe' }
    case 'bilibili':
      return bilibiliIcon ? { title: '正在获取 B 站视频资料', source: bilibiliIcon } : null
    case 'weather':
      return heweatherIcon ? { title: '正在查询天气', source: heweatherIcon } : null
    default:
      return null
  }
})
</script>

<template>
  <div
    class="flex min-h-[44px] items-center px-4 py-1.5"
    role="status"
    :aria-label="action?.title ?? 'AI 正在思考'"
  >
    <span class="relative flex h-7 items-center gap-1" aria-hidden="true">
      <i
        v-for="(height, index) in barHeights"
        :key="index"
        class="thinking-wave-bar"
        :style="{ height: `${height}px`, animationDelay: `${index * 150}ms` }"
      />
      <span v-if="action" class="thinking-action" :title="action.title">
        <SvgIcon v-if="action.source" :source="action.source" class="h-[11px] w-[11px]" />
        <Icon v-else-if="action.name" :name="action.name" :size="11" />
      </span>
    </span>
  </div>
</template>
