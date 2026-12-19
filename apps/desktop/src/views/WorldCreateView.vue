<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import type { WorldDefinition } from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import Button from '@/components/ui/form/Button.vue'
import Textarea from '@/components/ui/form/Textarea.vue'
import TextInput from '@/components/ui/form/TextInput.vue'
import WorldMapEditor from '@/components/world/WorldMapEditor.vue'
import SaveWorldTemplate from '@/components/world/SaveWorldTemplate.vue'
import { listSavedTemplates, renameSavedTemplate, removeSavedTemplate, exportSavedTemplate } from '@/components/world/saved-templates'
import { useAuthStore } from '@/stores/auth'
import { definitionIssues, normalizeDefinition } from '@/components/world/definition-draft'
import { ApiError } from '@/api/http'
import { worldApi } from '@/api/world'
import { useWorldStore } from '@/stores/world'

/**
 * 造城：一句话交给 Agent 起草，先看草稿再落库。
 * 生成的是「一份定义」，与编辑页同一套结构——所以预览里改完可以直接建，
 * 建完还能进编辑页继续调。
 */
const router = useRouter()
const world = useWorldStore()
const auth = useAuthStore()
const templateRevision = ref(0)
const templates = computed(() => {
  void templateRevision.value
  if (!auth.draftOwner) return []
  try { return listSavedTemplates(auth.draftOwner) } catch { return [] }
})
function chooseTemplate(index: number): void {
  const template = templates.value[index]
  if (!template || (draft.value && !window.confirm('选择模板会替换当前草稿，确定继续吗？'))) return
  draft.value = JSON.parse(JSON.stringify(template.definition)) as WorldDefinition
  warnings.value = []
}

const templateError = ref('')
function manageTemplate(name: string, action: 'rename' | 'remove' | 'export'): void {
  const owner = auth.draftOwner
  if (!owner) return
  try {
    templateError.value = ''
    if (action === 'rename') {
      const next = window.prompt('模板新名称', name)
      if (next === null) return
      renameSavedTemplate(owner, name, next)
    } else if (action === 'remove') {
      if (!window.confirm(`删除本地模板「${name}」？`)) return
      removeSavedTemplate(owner, name)
    } else {
      const url = URL.createObjectURL(new Blob([exportSavedTemplate(owner, name)], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = url; link.download = 'world-template.json'; link.click()
      URL.revokeObjectURL(url)
    }
    templateRevision.value++
  } catch (e) { templateError.value = e instanceof Error ? e.message : '模板操作失败' }
}

const prompt = ref('')
const name = ref('')
const generating = ref(false)
const creating = ref(false)
const error = ref<unknown>('')
const draft = ref<WorldDefinition | null>(null)
const warnings = ref<string[]>([])
const draftKey = computed(() => auth.draftOwner ? `world-create-draft:${JSON.stringify(auth.draftOwner)}` : '')
watch([draft, prompt, name], () => {
  if (!draftKey.value) return
  try { localStorage.setItem(draftKey.value, JSON.stringify({ draft: draft.value, prompt: prompt.value, name: name.value })) } catch { /* unavailable */ }
}, { deep: true })
onMounted(() => {
  try {
    const stored = draftKey.value && localStorage.getItem(draftKey.value)
    if (stored && window.confirm('发现本机造城草稿，是否恢复？')) {
      const value = JSON.parse(stored)
      prompt.value = typeof value.prompt === 'string' ? value.prompt : ''
      name.value = typeof value.name === 'string' ? value.name : ''
      draft.value = value.draft ? normalizeDefinition(value.draft) : null
    }
  } catch { /* ignore invalid or unavailable drafts */ }
})
onBeforeRouteLeave(() => creating.value || !(draft.value || prompt.value.trim() || name.value.trim()) || window.confirm('草稿尚未建城，确定离开吗？草稿会保存在本机。'))

const issues = computed(() => (draft.value ? definitionIssues(draft.value) : []))
const canGenerate = computed(() => prompt.value.trim().length >= 4 && !generating.value)
const canCreate = computed(
  () => !!draft.value && !creating.value && issues.value.length === 0 && !generating.value,
)

const EXAMPLES = [
  '海边的小港城，一家咖啡馆、一条栈桥街，住着几个慢吞吞的人',
  '山里的温泉小镇，有旅店、杂货铺和一间深夜食堂',
  '下着雨的旧城区，便利店 24 小时开着，街角有家唱片店',
]

function useExample(text: string): void {
  prompt.value = text
}

async function generate(): Promise<void> {
  if (!canGenerate.value) return
  if (draft.value && !window.confirm('重新起草会替换当前草稿，确定继续吗？')) return
  const original = JSON.stringify(draft.value)
  generating.value = true
  error.value = ''
  warnings.value = []
  try {
    const result = await worldApi.generate({
      prompt: prompt.value.trim(),
      ...(name.value.trim() ? { name: name.value.trim() } : {}),
    })
    if (JSON.stringify(draft.value) === original) {
      draft.value = normalizeDefinition(result.definition)
      warnings.value = result.warnings ?? []
    } else {
      error.value = '草稿在生成期间发生了变化，已保留当前编辑内容。'
    }
  } catch (e) {
    error.value = e instanceof ApiError ? e : '造城失败，换个描述再试'
  } finally {
    generating.value = false
  }
}

async function create(): Promise<void> {
  if (!draft.value || !canCreate.value) return
  creating.value = true
  error.value = ''
  try {
    const { worldId } = await worldApi.createFromDefinition(draft.value)
    try { if (draftKey.value) localStorage.removeItem(draftKey.value) } catch { /* unavailable */ }
    await world.loadWorlds(true)
    await router.push(`/world/${worldId}`)
  } catch (e) {
    if (e instanceof ApiError && Array.isArray(e.details) && e.details.length > 0) {
      error.value = e.details.map((row) => String(row)).join('；')
    } else {
      error.value = e instanceof ApiError ? e : '建城失败'
    }
  } finally {
    creating.value = false
  }
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <header class="flex h-12 shrink-0 items-center gap-2 bg-surface px-3" data-tauri-drag-region>
      <button
        type="button"
        class="press rounded-md p-1.5 text-muted transition-colors hover:bg-surface-2"
        title="返回"
        @click="router.push('/world')"
      >
        <Icon name="arrowLeft" :size="20" />
      </button>
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-[16px] font-semibold text-text-strong">造一座城</h1>
        <p class="truncate text-[11px] text-muted">
          {{ draft ? '草稿可以改，确认后才真的建出来' : '说清是什么地方、有哪几家店，剩下的交给它' }}
        </p>
      </div>
      <Button v-if="draft" icon="check" size="sm" variant="primary" :disabled="!canCreate" @click="create">
        {{ creating ? '建城中…' : '就这座，建城' }}
      </Button>
    </header>

    <div class="scroll-area min-h-0 flex-1 overflow-y-auto px-3 py-3">
      <div class="mx-auto flex max-w-[1180px] flex-col gap-2">
        <p v-if="error" class="animate-shake rounded-lg bg-danger/10 px-3 py-2 text-[12px] leading-relaxed text-danger">
          <ErrorText :error="error" />
        </p>

        <section v-if="templates.length" class="rounded-xl bg-surface-2 px-3 py-2">
          <p class="text-[13px] font-medium text-text-strong">本地模板</p>
          <p class="mt-1 text-[11px] text-muted">选择后可继续编辑，确认建城才会创建新世界。</p>
          <div class="mt-2 flex flex-wrap gap-2">
            <div v-for="(template, index) in templates" :key="template.name" class="flex flex-wrap items-center gap-1 rounded-lg bg-surface-3 p-1">
              <button type="button" class="press px-2 py-1 text-[12px] text-text" :disabled="generating || creating" @click="chooseTemplate(index)">{{ template.name }}</button>
              <button type="button" class="px-1 text-[12px] text-muted" :aria-label="`重命名 ${template.name}`" @click="manageTemplate(template.name, 'rename')">重命名</button>
              <button type="button" class="px-1 text-[12px] text-muted" :aria-label="`导出 ${template.name}`" @click="manageTemplate(template.name, 'export')">导出</button>
              <button type="button" class="px-1 text-[12px] text-muted" :aria-label="`删除 ${template.name}`" @click="manageTemplate(template.name, 'remove')">删除</button>
            </div>
          </div>
          <p v-if="templateError" role="alert" class="mt-1 text-[12px] text-danger">{{ templateError }}</p>
        </section>

        <!-- 描述 -->
        <section class="enter-rise rounded-xl bg-surface-2 px-3 py-2">
          <div class="flex items-baseline justify-between gap-2">
            <p class="text-[13px] font-medium text-text-strong">这座城是什么样</p>
            <button
              v-if="draft"
              type="button"
              class="press text-[12px] text-accent transition-opacity hover:opacity-80 disabled:opacity-40"
              :disabled="generating"
              @click="generate"
            >
              {{ generating ? '重画中…' : '按新描述重画' }}
            </button>
          </div>
          <Textarea
            v-model="prompt"
            class="mt-2"
            :rows="3"
            placeholder="例如：海边的小港城，一家咖啡馆和一条栈桥街，住着几个慢吞吞的人"
            :disabled="generating"
          />
          <div class="mt-2 flex flex-wrap items-center gap-2">
            <TextInput
              v-model="name"
              class="w-[200px]"
              size="sm"
              placeholder="城市名（可留空让它起）"
              :disabled="generating"
            />
            <Button icon="sparkles" size="sm" variant="primary" :disabled="!canGenerate" @click="generate">
              {{ generating ? '正在起草…' : draft ? '重新起草' : '让 AI 起草' }}
            </Button>
          </div>
          <div v-if="!draft" class="mt-2 flex flex-wrap gap-1.5">
            <button
              v-for="example in EXAMPLES"
              :key="example"
              type="button"
              class="press rounded-full bg-surface-3 px-2.5 py-1 text-[11px] text-muted transition-colors hover:text-text"
              @click="useExample(example)"
            >
              {{ example.slice(0, 12) }}…
            </button>
          </div>
        </section>

        <p v-if="generating" class="animate-fade-in py-6 text-center text-[12px] text-muted">
          正在读你的描述、排地点、定物价… 大概十几秒
        </p>

        <!-- 草稿 -->
        <template v-else-if="draft">
          <section v-if="warnings.length > 0" class="animate-rise-in rounded-xl bg-surface-2 px-3.5 py-2.5">
            <p class="text-[12px] font-medium text-text-strong">起草时的调整</p>
            <ul class="mt-1 flex flex-col gap-0.5">
              <li v-for="warning in warnings" :key="warning" class="text-[12px] leading-relaxed text-muted">
                · {{ warning }}
              </li>
            </ul>
          </section>

          <SaveWorldTemplate :definition="draft" :disabled="creating || issues.length > 0" @saved="templateRevision++" />
          <WorldMapEditor v-model="draft" :disabled="creating" />

        </template>

        <div v-else class="enter-rise rounded-xl bg-surface-2 px-3 py-6 text-center">
          <Icon name="globe" :size="26" class="text-muted" />
          <p class="mt-2 text-[13px] text-text-strong">还没有草稿</p>
          <p class="mt-1 text-[12px] leading-relaxed text-muted">
            一句话就够，生成后可以先审再建。
          </p>
        </div>
      </div>
    </div>
  </div>
</template>
