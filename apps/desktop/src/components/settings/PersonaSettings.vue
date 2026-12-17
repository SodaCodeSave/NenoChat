<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { AiPersona, AiProvider } from '@nenochat/shared'
import { RELATIONSHIP_STAGE_LABELS } from '@nenochat/shared'
import Avatar from '@/components/ui/Avatar.vue'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import SettingRow from '@/components/ui/form/SettingRow.vue'
import Switch from '@/components/ui/form/Switch.vue'
import Button from '@/components/ui/form/Button.vue'
import Alert from '@/components/ui/form/Alert.vue'
import TypeToConfirmDialog from '@/components/ui/form/TypeToConfirmDialog.vue'
import ProactiveSettings from './ProactiveSettings.vue'
import { aiApi } from '@/api/ai'
import { useAiStore } from '@/stores/ai'
import { useConversationsStore } from '@/stores/conversations'

const router = useRouter()
const conversations = useConversationsStore()
const ai = useAiStore()

const providers = ref<AiProvider[]>([])
const error = ref<unknown>(null)
const notice = ref<string | null>(null)

const pendingRemovePersona = ref<AiPersona | null>(null)
const removingPersona = ref(false)

/** 关系系统总闸跟随全局设置；读不到时按默认开启展示 */
const RELATIONSHIP_FALLBACK = true
const relationshipEnabled = ref(RELATIONSHIP_FALLBACK)
const relationshipSaving = ref(false)
const relationshipSaved = ref(false)
const relationshipError = ref<unknown>(null)
let relationshipTimer: ReturnType<typeof setTimeout> | null = null

watch(
  () => ai.globalSettings,
  (value) => {
    relationshipEnabled.value = value?.relationshipEnabled ?? RELATIONSHIP_FALLBACK
  },
  { immediate: true },
)

/** 总闸即时保存：关掉后 AI 不再总结关系，已有关系也不再注入对话 */
async function saveRelationshipEnabled(): Promise<void> {
  relationshipError.value = null
  relationshipSaving.value = true
  try {
    await ai.saveSettings({ relationshipEnabled: relationshipEnabled.value })
    relationshipSaved.value = true
    if (relationshipTimer) clearTimeout(relationshipTimer)
    relationshipTimer = setTimeout(() => {
      relationshipSaved.value = false
    }, 1600)
  } catch (e) {
    relationshipError.value = e instanceof Error ? e : '保存失败'
  } finally {
    relationshipSaving.value = false
  }
}

// 「已保存」的闪现定时器随组件清掉，避免切走设置页后还回来改状态
onBeforeUnmount(() => {
  if (relationshipTimer) clearTimeout(relationshipTimer)
})

/** 角色列表以 ai store 为准，通讯录与消息分区读的是同一份 */
const personas = computed(() => ai.userPersonas)
const hasProvider = computed(() => providers.value.length > 0)

/** 跟随全局的角色是否真的会主动发消息，要看那条总开关 */
function proactiveActive(persona: AiPersona): boolean {
  if (persona.proactiveMode === 'custom') return persona.proactive.enabled
  return ai.globalSettings?.proactiveEnabled ?? false
}

async function load(): Promise<void> {
  error.value = null
  try {
    // 角色编辑器与「新建角色」按钮都要用服务商列表，这里自己拉一份
    const providerResult = await aiApi.providers()
    providers.value = providerResult.providers
    await ai.load()
  } catch (e) {
    error.value = e instanceof Error ? e : '读取 AI 配置失败'
  }
}

/** 角色的增改都在独立页面里做，列表只负责跳转 */
const EDITOR_FROM = '/settings/persona'

function startCreate(): void {
  void router.push({ name: 'persona-new', query: { from: EDITOR_FROM } })
}

function startEdit(persona: AiPersona): void {
  void router.push({
    name: 'persona-editor',
    params: { personaId: persona.id },
    query: { from: EDITOR_FROM },
  })
}

async function removePersona(): Promise<void> {
  const persona = pendingRemovePersona.value
  if (!persona) return
  error.value = null
  removingPersona.value = true
  try {
    await aiApi.deletePersona(persona.id)
    ai.removeLocal(persona.id)
    await conversations.refresh().catch(() => undefined)
    notice.value = '已删除角色'
  } catch (e) {
    error.value = e instanceof Error ? e : '删除失败'
  } finally {
    removingPersona.value = false
    pendingRemovePersona.value = null
  }
}

async function openChat(persona: AiPersona): Promise<void> {
  error.value = null
  try {
    const providerId = persona.providerId ?? providers.value[0]?.id
    if (!providerId) throw new Error('请先添加 AI 服务商')
    const result = await aiApi.openConversation({ personaId: persona.id, providerId })
    await conversations.refresh()
    await router.push(`/c/${result.conversation.id}`)
  } catch (e) {
    error.value = e instanceof Error ? e : '无法打开 AI 会话'
  }
}

onMounted(() => {
  void load()
})
</script>

<template>
  <div class="space-y-3">
    <Alert v-if="error" tone="danger"><ErrorText :error="error" /></Alert>
    <Alert v-else-if="notice" tone="success">{{ notice }}</Alert>

    <SettingsCard
      id="personas"
      title="AI 角色"
      description="角色会出现在消息列表与通讯录里，点角色进独立页面调整设定、提示词与开场白"
      icon="users"
    >
      <template #actions>
        <Button
          size="sm"
          icon="plus"
          :disabled="!hasProvider"
          :title="hasProvider ? '新建 AI 角色' : '请先添加服务商'"
          @click="startCreate"
        >
          新建角色
        </Button>
      </template>

      <p v-if="personas.length === 0" class="py-2 text-[12px] text-muted">
        还没有 AI 角色，创建一个就会自动出现在消息列表与通讯录里。
      </p>

      <div v-else class="space-y-1">
        <div
          v-for="persona in personas"
          :key="persona.id"
          class="flex items-center gap-2.5 rounded-lg bg-surface py-2 pl-2.5 pr-2 transition-colors hover:bg-surface-3/40"
        >
          <button
            type="button"
            class="flex min-w-0 flex-1 items-center gap-2.5 text-left"
            :title="`编辑「${persona.name}」`"
            @click="startEdit(persona)"
          >
            <Avatar :name="persona.name" :src="persona.avatarUrl" :seed="persona.id" :size="34" />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-[13px] font-medium text-text-strong">
                {{ persona.name }}
              </span>
              <span class="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-muted">
                <span
                  v-if="persona.relationship"
                  class="shrink-0 rounded bg-mention/10 px-1 text-[10px] font-normal text-mention"
                >
                  {{ RELATIONSHIP_STAGE_LABELS[persona.relationship.stage] }}
                </span>
                <span
                  v-if="proactiveActive(persona)"
                  class="shrink-0 rounded bg-accent/12 px-1 text-[10px] font-normal text-accent"
                >
                  主动消息
                </span>
                <span
                  v-if="persona.proactiveMode === 'global'"
                  class="shrink-0 rounded bg-surface-2 px-1 text-[10px] font-normal text-muted"
                >
                  跟随全局
                </span>
                <span class="min-w-0 flex-1 truncate">
                  {{
                    persona.interests.length > 0
                      ? persona.interests.join(' · ')
                      : persona.description || persona.systemPrompt.slice(0, 40)
                  }}
                </span>
              </span>
            </span>
          </button>
          <Button icon="message" size="sm" variant="primary" @click="openChat(persona)">聊天</Button>
          <Button
            variant="ghost"
            size="sm"
            icon="edit"
            title="编辑角色"
            aria-label="编辑角色"
            @click="startEdit(persona)"
          />
          <Button
            variant="ghost"
            size="sm"
            icon="trash"
            class="hover:!bg-danger/10 hover:!text-danger"
            title="删除角色"
            aria-label="删除角色"
            @click="pendingRemovePersona = persona"
          />
        </div>
      </div>
    </SettingsCard>

    <SettingsCard
      id="relationship"
      title="关系系统"
      description="AI 总结记忆时同步更新与你的关系（阶段 + 描述），关系会写进角色的提示词"
      icon="heart"
    >
      <SettingRow
        label="启用关系系统"
        description="开启后每次记忆总结都会让 AI 顺手更新关系；关闭后不再自动总结，已有关系也不会带进对话。"
      >
        <template #hint>
          <p v-if="relationshipError" class="mt-1 text-[11px] text-danger"><ErrorText :error="relationshipError" /></p>
          <p v-else-if="relationshipSaving" class="mt-1 text-[11px] text-muted">保存中…</p>
          <p v-else-if="relationshipSaved" class="mt-1 text-[11px] text-success">已保存</p>
        </template>
        <Switch
          :model-value="relationshipEnabled"
          aria-label="启用关系系统"
          @update:model-value="
            (value) => {
              relationshipEnabled = value
              saveRelationshipEnabled()
            }
          "
        />
      </SettingRow>
    </SettingsCard>

    <ProactiveSettings />

    <TypeToConfirmDialog
      :open="Boolean(pendingRemovePersona)"
      title="删除这个 AI 角色？"
      :description="`「${pendingRemovePersona?.name ?? ''}」的聊天记录会一起移除，此操作不可撤销。`"
      :confirm-text="pendingRemovePersona?.name ?? ''"
      subject-label="角色名"
      confirm-label="删除角色"
      :loading="removingPersona"
      @update:open="(value) => !value && (pendingRemovePersona = null)"
      @confirm="removePersona"
    />
  </div>
</template>
