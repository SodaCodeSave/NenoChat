<script setup lang="ts">
import { computed } from 'vue'
import { directionalIcons, iconComponents, type IconName } from './icons'

const props = withDefaults(
  defineProps<{
    name: IconName
    size?: number
    strokeWidth?: number
    filled?: boolean
    motion?: 'rotate' | 'scale' | 'shrink' | 'slide-left'
  }>(),
  { size: 18, strokeWidth: 1.8, filled: false },
)

const component = computed(() => iconComponents[props.name])
const weight = computed(() => (props.filled ? 'fill' : 'regular'))
const motionClass = computed(() => {
  const motion = props.motion ?? (directionalIcons.has(props.name) ? 'rotate' : 'scale')
  return `icon-motion-${motion}`
})
</script>

<template>
  <component
    :is="component"
    :size="props.size"
    :weight="weight"
    aria-hidden="true"
    class="inline-icon shrink-0"
    :class="motionClass"
  />
</template>
