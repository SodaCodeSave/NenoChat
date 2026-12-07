<script setup lang="ts">
defineProps<{ title: string }>()
</script>

<template>
  <div class="pt-2 first:pt-0">
    <h3 class="mb-2 px-1 text-[11px] font-medium uppercase tracking-wide text-muted">
      {{ title }}
    </h3>
  </div>
</template>
