<script setup lang="ts">
import { computed } from 'vue'
import { directionalIcons, iconComponents, type IconName } from './icons'

const props = withDefaults(
  defineProps<{
    name: IconName
    size?: number
    strokeWidth?: number
    filled?: boolean
  }>(),
  { size: 18, strokeWidth: 1.8, filled: false },
)

const component = computed(() => iconComponents[props.name])
const weight = computed(() => (props.filled ? 'fill' : 'regular'))
const motionClass = computed(() =>
  directionalIcons.has(props.name) ? 'icon-motion-rotate' : 'icon-motion-scale',
)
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
