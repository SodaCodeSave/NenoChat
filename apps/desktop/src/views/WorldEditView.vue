<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { errorText } from '@/api/error-display'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import type { WorldDefinition } from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import Button from '@/components/ui/form/Button.vue'
import WorldMapEditor from '@/components/world/WorldMapEditor.vue'
import SaveWorldTemplate from '@/components/world/SaveWorldTemplate.vue'
import { definitionIssues, normalizeDefinition } from '@/components/world/definition-draft'
import { ApiError } from '@/api/http'
import { worldApi } from '@/api/world'
import { useWorldStore } from '@/stores/world'
import { useAuthStore } from '@/stores/auth'

/**
 * 整份定义的编辑页。
 * 保存是把整份定义写回去：有 id 的更新、没 id 的新增、定义里没有的删除。
 * 删除保护（店里有当班、岗位有人排班、店员有流水）由服务端拦，错误直接展示。
 */
const route = useRoute()
const router = useRouter()
const world = useWorldStore()
const auth = useAuthStore()

const worldId = computed(() => String(route.params.worldId ?? ''))
const definition = ref<WorldDefinition | null>(null)
const snapshot = ref('')
const loading = ref(true)
const saving = ref(false)
const error = ref<unknown>('')
const savedAt = ref(0)
const needsReload = ref(false)
const revision = ref<number | undefined>()
let scope = 0
const draftKey = computed(() => auth.draftOwner ? `world-edit-draft:${JSON.stringify([auth.draftOwner, worldId.value])}` : '')

const dirty = computed(() => !!definition.value && JSON.stringify(definition.value) !== snapshot.value)
const issues = computed(() => (definition.value ? definitionIssues(definition.value) : []))
const canSave = computed(() => dirty.value && !saving.value && !needsReload.value && issues.value.length === 0)

watch(definition, (value) => {
  if (!draftKey.value || !value || loading.value || saving.value) return
  try {
    if (dirty.value) localStorage.setItem(draftKey.value, JSON.stringify({ definition: value, revision: revision.value, base: snapshot.value }))
    else localStorage.removeItem(draftKey.value)
  } catch { /* storage may be unavailable */ }
}, { deep: true })
const canLeave = () => !dirty.value || window.confirm('有未保存的改动，确定离开吗？草稿会保存在本机。')
onBeforeRouteLeave(canLeave)
onBeforeRouteUpdate((to, from) => to.params.worldId === from.params.worldId || canLeave())

const statusText = computed(() => {
  if (error.value) return errorText(error.value)
  if (saving.value) return '保存中…'
  if (savedAt.value > 0 && !dirty.value) return '已保存'
  if (issues.value.length > 0) return `有 ${issues.value.length} 处要改，改完才能保存`
  if (dirty.value) return '有未保存的改动'
  if (revision.value === undefined) return '旧版服务端不支持版本冲突保护'
  return '改动保存后，聊天里的世界立刻按新设定运转'
})

async function load(): Promise<void> {
  const turn = ++scope
  const id = worldId.value
  const key = draftKey.value
  const current = () => turn === scope && id === worldId.value && key === draftKey.value
  loading.value = true
  saving.value = false
  needsReload.value = false
  savedAt.value = 0
  revision.value = undefined
  definition.value = null
  snapshot.value = ''
  error.value = ''
  try {
    const { definition: loaded, revision: loadedRevision } = await worldApi.definition(id)
    if (!current()) return
    revision.value = loadedRevision
    const normalized = normalizeDefinition(loaded)
    definition.value = normalized
    snapshot.value = JSON.stringify(normalized)
    try {
      const stored = key && localStorage.getItem(key)
      if (stored && window.confirm('发现本机未保存的编辑草稿，是否恢复？')) {
        const saved = JSON.parse(stored)
        definition.value = normalizeDefinition(saved.definition ?? saved)
        if (saved.base !== snapshot.value || saved.revision !== loadedRevision) {
          needsReload.value = true
          error.value = '草稿基于不同版本，已恢复供参考；请复制需要的内容后重新进入编辑页。'
        }
      }
    } catch { /* ignore invalid or unavailable drafts */ }
  } catch (e) {
    if (current()) error.value = e instanceof ApiError ? e : '读不到这份定义'
  } finally {
    if (current()) loading.value = false
  }
}

async function save(): Promise<void> {
  if (!definition.value || !canSave.value) return
  const turn = scope
  const id = worldId.value
  const key = draftKey.value
  const current = () => turn === scope && id === worldId.value && key === draftKey.value
  saving.value = true
  error.value = ''
  try {
    const result = await worldApi.saveDefinition(id, definition.value, revision.value)
    if (!current()) return
    // 新服务端直接返回已分配 ID 的定义；旧服务端需要重新读取。
    if (result?.definition) {
      definition.value = normalizeDefinition(result.definition)
      revision.value = result.revision
      snapshot.value = JSON.stringify(definition.value)
    } else {
      try {
        const { definition: canonical, revision: canonicalRevision } = await worldApi.definition(id)
        if (!current()) return
        definition.value = normalizeDefinition(canonical)
        revision.value = canonicalRevision
        snapshot.value = JSON.stringify(definition.value)
      } catch {
        if (!current()) return
        needsReload.value = true
        error.value = '保存请求已成功，但无法读取已保存的定义。请重新进入编辑页后再修改，避免重复新增。'
        return
      }
    }
    savedAt.value = Date.now()
    try { if (key && current()) localStorage.removeItem(key) } catch { /* unavailable */ }
    try { await world.loadWorlds(true) } catch { /* 列表刷新失败不代表保存失败 */ }
  } catch (e) {
    if (!current()) return
    if (e instanceof ApiError && e.status === 409) needsReload.value = true
    if (e instanceof ApiError && Array.isArray(e.details) && e.details.length > 0) {
      error.value = e.details.map((row) => String(row)).join('；')
    } else {
      error.value = e instanceof ApiError ? e : '保存失败'
    }
  } finally {
    if (current()) saving.value = false
  }
}

watch([worldId, draftKey], () => void load(), { immediate: true, flush: 'sync' })
onBeforeUnmount(() => { scope++ })
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <header class="flex h-12 shrink-0 items-center gap-2 bg-surface px-3" data-tauri-drag-region>
      <button
        type="button"
        class="press rounded-md p-1.5 text-muted transition-colors hover:bg-surface-2"
        title="返回"
        @click="router.push(`/world/${worldId}`)"
      >
        <Icon name="arrowLeft" :size="20" />
      </button>
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-[16px] font-semibold text-text-strong">
          {{ definition?.name ?? '编辑世界' }}
        </h1>
        <p class="truncate text-[11px]" :class="error ? 'text-danger' : 'text-muted'">{{ statusText }}</p>
      </div>
      <Button icon="check" size="sm" variant="primary" :disabled="!canSave" @click="save">
        {{ saving ? '保存中…' : '保存' }}
      </Button>
    </header>

    <div class="scroll-area min-h-0 flex-1 overflow-y-auto px-3 py-3 lg:overflow-hidden">
      <div class="mx-auto flex max-w-[1180px] flex-col gap-2 lg:h-full lg:min-h-0">
        <p v-if="loading" class="py-8 text-center text-[12px] text-muted">正在读取定义…</p>
        <div v-else-if="!definition" class="rounded-xl bg-surface-2 px-3 py-6 text-center">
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
