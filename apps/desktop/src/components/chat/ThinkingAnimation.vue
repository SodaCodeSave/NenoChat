<script setup lang="ts">
import { computed } from 'vue'
import type { ConnectorActionMeta } from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import SvgIcon from '@/components/ui/SvgIcon.vue'
import { connectorPresetOf } from '@/config/connectors'
import type { ThinkingAnimationStyle } from '@/stores/ui'

const props = withDefaults(
  defineProps<{
    /** 正在执行的连接器动作 */
    liveConnector?: ConnectorActionMeta['kind'] | null
    /** 正在调用的工具名 */
    liveTool?: string | null
    /** 动画样式 */
    variant?: ThinkingAnimationStyle
  }>(),
  { liveConnector: null, liveTool: null, variant: 'wave' },
)

type ActionView = {
  title: string
  source?: string
  name?: 'search' | 'globe' | 'sparkles'
}

const bilibiliIcon = connectorPresetOf('bilibili')?.icon ?? null
const heweatherIcon = connectorPresetOf('heweather')?.icon ?? null

/** 波浪条的高度分布：中间高、两边低 */
const barHeights = [7, 13, 19, 13, 7]
/** 脉冲圆点依次涨缩的错峰延时 */
const dotDelays = [0, 150, 300]
/** 矩阵扫描逐格点亮的延时，按行错开 */
const matrixDelays = [0, 120, 240, 120, 240, 360, 240, 360, 480]
/** 粒子汇聚的起始偏移，绕中心均匀分布 */
const particleOffsets = [
  { x: '-9px', y: '-6px' },
  { x: '0px', y: '-9px' },
  { x: '9px', y: '-6px' },
  { x: '9px', y: '6px' },
  { x: '0px', y: '9px' },
  { x: '-9px', y: '6px' },
]
/** 粒子依次汇聚的错峰延时 */
const particleDelays = [0, 120, 240, 360, 480, 600]

const variant = computed(() => props.variant ?? 'wave')

/** 实时动作映射到动画旁的角标，没有动作时不显示 */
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
      <template v-if="variant === 'wave'">
        <i
          v-for="(height, index) in barHeights"
          :key="index"
          class="thinking-wave-bar"
          :style="{ height: `${height}px`, animationDelay: `${index * 150}ms` }"
        />
      </template>

      <span v-else-if="variant === 'dots'" class="flex items-center gap-1.5">
        <i
          v-for="(delay, index) in dotDelays"
          :key="index"
          class="thinking-dot"
          :style="{ animationDelay: `${delay}ms` }"
        />
      </span>

      <span v-else-if="variant === 'particles'" class="relative block h-7 w-7">
        <i
          v-for="(offset, index) in particleOffsets"
          :key="index"
          class="thinking-particle"
          :style="{
            '--tx': offset.x,
            '--ty': offset.y,
            animationDelay: `${particleDelays[index]}ms`,
          }"
        />
      </span>

      <span v-else class="grid grid-cols-3 gap-1">
        <i
          v-for="(delay, index) in matrixDelays"
          :key="index"
          class="thinking-matrix-cell"
          :style="{ animationDelay: `${delay}ms` }"
        />
      </span>

      <span v-if="action" class="thinking-action" :title="action.title">
        <SvgIcon v-if="action.source" :source="action.source" class="h-[11px] w-[11px]" />
        <Icon v-else-if="action.name" :name="action.name" :size="11" />
      </span>
    </span>
  </div>
</template>
