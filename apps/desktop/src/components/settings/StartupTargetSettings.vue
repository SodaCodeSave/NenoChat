<script setup lang="ts">
import { computed } from 'vue'
import type { IconName } from '@/components/ui/icons'
import Field from '@/components/ui/form/Field.vue'
import Select, { type SelectOption } from '@/components/ui/form/Select.vue'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import { useAiStore } from '@/stores/ai'
import { useConversationsStore } from '@/stores/conversations'
import { useUiStore } from '@/stores/ui'

const ui = useUiStore()
const ai = useAiStore()
const conversations = useConversationsStore()

/** 一级页面选项：关掉对应开关后从列表里剔除，避免出现点了却被路由守卫弹回的路径 */
interface PageTarget {
  key: string
  label: string
  description: string
  icon: IconName
}

const pageTargets = computed<PageTarget[]>(() => {
  const pages: PageTarget[] = [
    { key: 'messages', label: '消息首页', description: '打开软件进入消息列表', icon: 'message' },
  ]
  if (!ui.roleplayEnabled) return pages
  pages.push(
    { key: 'contacts', label: '通讯录', description: '打开软件进入通讯录', icon: 'users' },
    { key: 'moments', label: '动态', description: '打开软件进入动态广场', icon: 'compass' },
  )
  if (ui.nenoWorldEnabled) {
    pages.push({ key: 'world', label: 'NenoWorld', description: '打开软件进入世界地图', icon: 'globe' })
  }
  return pages
})

/** AI 选项沿用 IM 连接那套：角色头像 + 角色名 + 会话名，数据取当前模式可见的 AI 私聊 */
const aiOptions = computed<SelectOption[]>(() =>
  conversations.aiConversations
    .filter((conversation) => !conversation.deletedAt && conversation.aiPersonaId)
    .map((conversation) => {
      const persona = ai.personaOf(conversation.id)
      return {
        value: `ai:${conversation.id}`,
        label: `${persona?.name ?? 'AI'} · ${conversation.name || '私聊'}`,
        description: '直接进入这条 AI 私聊',
        avatar: { src: persona?.avatarUrl ?? conversation.avatarUrl, name: persona?.name ?? 'AI', seed: conversation.aiPersonaId ?? conversation.id },
        group: 'AI',
      }
    }),
)

/** reka 的选择项不接受空值，用哨兵表示「沿用上次会话」 */
const DEFAULT_SENTINEL = 'default'

const options = computed<SelectOption[]>(() => [
  { value: DEFAULT_SENTINEL, label: '沿用上次会话', description: '启动后回到上次停留的会话', icon: null },
  ...pageTargets.value.map((page) => ({
    value: `page:${page.key}`,
    label: page.label,
    description: page.description,
    icon: null,
    group: '页面',
  })),
  ...aiOptions.value,
])

const selected = computed<string>({
  get: () => ui.startupTarget ?? DEFAULT_SENTINEL,
  set: (next) => ui.setStartupTarget(next === DEFAULT_SENTINEL ? null : next),
})
</script>

<template>
  <SettingsCard
    id="startup"
    title="启动页面"
    description="选择打开软件时默认进入的页面或 AI 私聊。选中的会话被删除后会自动回退到上次停留的会话。"
    icon="arrowUp"
  >
    <Field
      label="默认进入"
      for-id="startup-target"
      hint="留空表示沿用旧行为：每次启动回到上次停留的会话。切换模式或关闭 NenoWorld 后，不适用的页面会自动从列表里移除。"
    >
      <Select
        id="startup-target"
        v-model="selected"
        :options="options"
        placeholder="沿用上次会话"
      />
    </Field>
  </SettingsCard>
</template>
