<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { WorldDefinition } from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import Textarea from '@/components/ui/form/Textarea.vue'
import TextInput from '@/components/ui/form/TextInput.vue'
import WorldMapEditor from '@/components/world/WorldMapEditor.vue'
import SaveWorldTemplate from '@/components/world/SaveWorldTemplate.vue'
import { listSavedTemplates } from '@/components/world/saved-templates'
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

const prompt = ref('')
const name = ref('')
const generating = ref(false)
const creating = ref(false)
const error = ref<unknown>('')
const draft = ref<WorldDefinition | null>(null)
const warnings = ref<string[]>([])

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
  generating.value = true
  error.value = ''
  warnings.value = []
  try {
    const result = await worldApi.generate({
      prompt: prompt.value.trim(),
      ...(name.value.trim() ? { name: name.value.trim() } : {}),
    })
    draft.value = normalizeDefinition(result.definition)
    warnings.value = result.warnings ?? []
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
    <header class="flex h-14 shrink-0 items-center gap-2 bg-surface px-3" data-tauri-drag-region>
      <button
        type="button"
        class="rounded-md p-1.5 text-muted transition-colors hover:bg-surface-2"
        title="返回"
        @click="router.push('/world')"
      >
        <Icon name="arrowLeft" :size="20" />
      </button>
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-[14px] font-semibold text-text-strong">造一座城</h1>
        <p class="truncate text-[11px] text-muted">
          {{ draft ? '草稿可以改，确认后才真的建出来' : '说清是什么地方、有哪几家店，剩下的交给它' }}
        </p>
      </div>
      <button
        v-if="draft"
        type="button"
        class="press flex items-center gap-1.5 rounded-lg bg-accent px-2.5 py-1.5 text-[12px] font-medium text-accent-text transition-opacity hover:opacity-90 disabled:opacity-40"
        :disabled="!canCreate"
        @click="create"
      >
        <Icon name="check" :size="14" />
        {{ creating ? '建城中…' : '就这座，建城' }}
      </button>
    </header>

    <div class="scroll-area min-h-0 flex-1 overflow-y-auto px-4 py-4">
      <div class="mx-auto flex max-w-[1180px] flex-col gap-3">
        <p v-if="error" class="animate-shake rounded-lg bg-danger/10 px-3 py-2 text-[12px] leading-relaxed text-danger">
          <ErrorText :error="error" />
        </p>

        <section v-if="templates.length" class="rounded-xl bg-surface-2 px-3.5 py-3">
          <p class="text-[13px] font-medium text-text-strong">本地模板</p>
          <p class="mt-1 text-[11px] text-muted">选择后可继续编辑，确认建城才会创建新世界。</p>
          <div class="mt-2 flex flex-wrap gap-2">
            <button v-for="(template, index) in templates" :key="index" type="button" class="rounded-lg bg-surface-3 px-3 py-1 text-text" :disabled="generating || creating" @click="chooseTemplate(index)">{{ template.name }}</button>
          </div>
        </section>

        <!-- 描述 -->
        <section class="enter-rise rounded-xl bg-surface-2 px-3.5 py-3">
          <div class="flex items-baseline justify-between gap-2">
            <p class="text-[13px] font-medium text-text-strong">这座城是什么样</p>
            <button
              v-if="draft"
              type="button"
              class="text-[11.5px] text-accent transition-opacity hover:opacity-80 disabled:opacity-40"
              :disabled="generating"
              @click="generate"
            >
              {{ generating ? '重画中…' : '按新描述重画' }}
            </button>
          </div>
          <Textarea
            v-model="prompt"
            class="mt-2"
            :rows="4"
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
            <button
              type="button"
              class="press flex items-center gap-1.5 rounded-lg bg-accent px-2.5 py-1.5 text-[12px] font-medium text-accent-text transition-opacity hover:opacity-90 disabled:opacity-40"
              :disabled="!canGenerate"
              @click="generate"
            >
              <Icon name="sparkles" :size="14" />
              {{ generating ? '正在起草…' : draft ? '重新起草' : '让 AI 起草' }}
            </button>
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

        <p v-if="generating" class="animate-pulse py-8 text-center text-[12px] text-muted">
          正在读你的描述、排地点、定物价… 大概十几秒
        </p>

        <!-- 草稿 -->
        <template v-else-if="draft">
          <section v-if="warnings.length > 0" class="animate-rise-in rounded-xl bg-surface-2 px-3.5 py-2.5">
            <p class="text-[12px] font-medium text-text-strong">起草时的调整</p>
            <ul class="mt-1 flex flex-col gap-0.5">
              <li v-for="warning in warnings" :key="warning" class="text-[11.5px] leading-relaxed text-muted">
                · {{ warning }}
              </li>
            </ul>
          </section>

          <SaveWorldTemplate :definition="draft" :disabled="creating || issues.length > 0" @saved="templateRevision++" />
          <WorldMapEditor v-model="draft" :disabled="creating" />

          <p class="px-1 pb-2 text-[11px] leading-relaxed text-muted">
            建好以后可以在城市页右上角进编辑，随时改价格、营业时间、店员和岗位。
          </p>
        </template>

        <div v-else class="enter-rise rounded-xl bg-surface-2 px-4 py-8 text-center">
          <Icon name="globe" :size="26" class="text-muted" />
          <p class="mt-2 text-[12.5px] text-text-strong">还没有草稿</p>
          <p class="mt-1 text-[11.5px] leading-relaxed text-muted">
            一句话就够。它会给地点、店铺、商品定价、店员和招聘岗位，你审一遍再决定建不建。
          </p>
        </div>
      </div>
    </div>
  </div>
</template>
