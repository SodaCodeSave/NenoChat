<script setup lang="ts">
import Icon from '@/components/ui/Icon.vue'
import type { PersonaSectionMeta } from './persona-sections'

/** 角色表单里的一个分组：统一标题样式与锚点 id，目录靠 id 定位到这里 */
defineProps<{ meta: PersonaSectionMeta }>()
</script>

<template>
  <section :id="meta.id" class="enter-rise scroll-mt-6">
    <header class="mb-3 flex items-center gap-2">
      <span class="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-accent-soft text-accent">
        <Icon :name="meta.icon" :size="13" />
      </span>
      <h3 class="shrink-0 text-[13px] font-semibold text-text-strong">{{ meta.label }}</h3>
      <p class="min-w-0 truncate text-[11px] text-muted">{{ meta.hint }}</p>
    </header>
    <div class="space-y-3">
      <slot />
    </div>
  </section>
</template>
