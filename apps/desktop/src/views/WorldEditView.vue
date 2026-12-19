<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, onMounted, ref } from 'vue'
import { errorText } from '@/api/error-display'
import { useRoute, useRouter } from 'vue-router'
import type { WorldDefinition } from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import WorldMapEditor from '@/components/world/WorldMapEditor.vue'
import SaveWorldTemplate from '@/components/world/SaveWorldTemplate.vue'
import { definitionIssues, normalizeDefinition } from '@/components/world/definition-draft'
import { ApiError } from '@/api/http'
import { worldApi } from '@/api/world'
import { useWorldStore } from '@/stores/world'

/**
 * 整份定义的编辑页。
 * 保存是把整份定义写回去：有 id 的更新、没 id 的新增、定义里没有的删除。
 * 删除保护（店里有当班、岗位有人排班、店员有流水）由服务端拦，错误直接展示。
 */
const route = useRoute()
const router = useRouter()
const world = useWorldStore()

const worldId = computed(() => String(route.params.worldId ?? ''))
const definition = ref<WorldDefinition | null>(null)
const snapshot = ref('')
const loading = ref(true)
const saving = ref(false)
const error = ref<unknown>('')
const savedAt = ref(0)

const dirty = computed(() => !!definition.value && JSON.stringify(definition.value) !== snapshot.value)
const issues = computed(() => (definition.value ? definitionIssues(definition.value) : []))
const canSave = computed(() => dirty.value && !saving.value && issues.value.length === 0)

const statusText = computed(() => {
  if (error.value) return errorText(error.value)
  if (saving.value) return '保存中…'
  if (savedAt.value > 0 && !dirty.value) return '已保存'
  if (issues.value.length > 0) return `有 ${issues.value.length} 处要改，改完才能保存`
  if (dirty.value) return '有未保存的改动'
  return '改动保存后，聊天里的世界立刻按新设定运转'
})

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const { definition: loaded } = await worldApi.definition(worldId.value)
    const normalized = normalizeDefinition(loaded)
    definition.value = normalized
    snapshot.value = JSON.stringify(normalized)
  } catch (e) {
    error.value = e instanceof ApiError ? e : '读不到这份定义'
  } finally {
    loading.value = false
  }
}

async function save(): Promise<void> {
  if (!definition.value || !canSave.value) return
  saving.value = true
  error.value = ''
  try {
    await worldApi.saveDefinition(worldId.value, definition.value)
    // 服务端会写回新增条目的 id：重新读一遍，第二次保存才不会重复新增
    await load()
    await world.loadWorlds(true)
    savedAt.value = Date.now()
  } catch (e) {
    if (e instanceof ApiError && Array.isArray(e.details) && e.details.length > 0) {
      error.value = e.details.map((row) => String(row)).join('；')
    } else {
      error.value = e instanceof ApiError ? e : '保存失败'
    }
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <header class="flex h-14 shrink-0 items-center gap-2 bg-surface px-3" data-tauri-drag-region>
      <button
        type="button"
        class="rounded-md p-1.5 text-muted transition-colors hover:bg-surface-2"
        title="返回"
        @click="router.push(`/world/${worldId}`)"
      >
        <Icon name="arrowLeft" :size="20" />
      </button>
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-[14px] font-semibold text-text-strong">
          {{ definition?.name ?? '编辑世界' }}
        </h1>
        <p class="truncate text-[11px]" :class="error ? 'text-danger' : 'text-muted'">{{ statusText }}</p>
      </div>
      <button
        type="button"
        class="flex items-center gap-1.5 rounded-lg bg-accent px-2.5 py-1.5 text-[12px] font-medium text-accent-text transition-opacity hover:opacity-90 disabled:opacity-40"
        :disabled="!canSave"
        @click="save"
      >
        <Icon name="check" :size="14" />
        {{ saving ? '保存中…' : '保存' }}
      </button>
    </header>

    <div class="scroll-area min-h-0 flex-1 overflow-y-auto px-4 py-4 lg:overflow-hidden">
      <div class="mx-auto flex max-w-[1180px] flex-col gap-3 lg:h-full lg:min-h-0">
        <p v-if="loading" class="py-10 text-center text-[12px] text-muted">正在读取定义…</p>
        <div v-else-if="!definition" class="rounded-xl bg-surface-2 px-4 py-8 text-center">
          <p class="text-[13px] text-text-strong">读不到这座城</p>
          <p class="mt-1 text-[12px] text-muted"><ErrorText :error="error" fallback="它可能已经被删掉了" /></p>
        </div>
        <template v-else>
          <SaveWorldTemplate :definition="definition" :disabled="saving || issues.length > 0" />
          <WorldMapEditor v-model="definition" class="lg:flex-1" :disabled="saving" />
        </template>
      </div>
    </div>
  </div>
</template>
