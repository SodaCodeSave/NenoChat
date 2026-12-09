<script setup lang="ts">
/**
 * Beta 角标：跟着 NenoWorld 走，任何地方出现它都要能一眼看出「这不是稳定功能」。
 * 只做展示，尺寸由调用方用 class 调。
 */
withDefaults(defineProps<{ label?: string }>(), { label: 'Beta' })
</script>

<template>
  <span
    class="inline-flex shrink-0 items-center rounded-full bg-accent-soft px-1.5 py-[1px] text-[9.5px] font-semibold tracking-wide text-accent uppercase"
  >
    {{ label }}
  </span>
</template>
