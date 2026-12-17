<script setup lang="ts">
import { ref } from 'vue'
import ErrorText from '@/components/ui/ErrorText.vue'
import Icon from '@/components/ui/Icon.vue'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import SettingRow from '@/components/ui/form/SettingRow.vue'
import Switch from '@/components/ui/form/Switch.vue'
import { useAiStore } from '@/stores/ai'
import { useConversationsStore } from '@/stores/conversations'
import { useUiStore } from '@/stores/ui'

/**
 * 使用模式总开关：决定这个客户端是「角色扮演聊天」还是「独立 Agent 对话」。
 * 关掉扮演后切到独立的对话模式：由单独的通用 AI 助手接管，支持多对话、
 * 记忆统一为全局；角色、表情包、动态与 NenoWorld 入口一起隐藏。
 * 两边的会话与行为互不干扰，角色、剧情与会话本身都留在库里，重新打开就能接着用。
 */
const ui = useUiStore()
const ai = useAiStore()
const conversations = useConversationsStore()

const saving = ref(false)
const error = ref<unknown>(null)

const affected = [
  '切换为独立的 AI 助手，不再带角色人设与扮演规则',
  '支持多条独立对话，每条对话有自己的上下文，记忆统一为全局',
  '角色与互动、表情包、动态、NenoWorld 的入口全部隐藏',
  '两种模式的会话互相隔离；已有角色、剧情、世界数据原样保留，重新打开即恢复',
] as const

async function toggleRoleplay(next: boolean): Promise<void> {
  if (saving.value) return
  saving.value = true
  error.value = null
  try {
    await ui.setRoleplayEnabled(next)
    // 列表按模式过滤、角色表多了/少了通用助手：切完立刻对齐一次服务端
    await Promise.all([
      conversations.refresh().catch(() => undefined),
      ai.load(true).catch(() => undefined),
    ])
  } catch (e) {
    error.value = e instanceof Error ? e : '切换失败，请稍后再试'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div>
    <SettingsCard
      id="mode"
      title="角色扮演"
      description="关掉后切换成独立的 Agent 对话模式，不再有角色扮演"
      icon="swap"
    >
      <SettingRow
        label="启用角色扮演"
        description="开着时角色会按人设说话、带动作描写，记忆按角色隔离；关掉后换成独立的 AI 助手，按普通对话处理"
        for-id="roleplay-toggle"
      >
        <Switch
          id="roleplay-toggle"
          :model-value="ui.roleplayEnabled"
          :disabled="saving"
          @update:model-value="(next: boolean) => toggleRoleplay(next)"
        />
      </SettingRow>

      <p v-if="error" class="animate-shake mt-2 text-[12px] text-danger"><ErrorText :error="error" /></p>

      <div class="mt-3 rounded-xl bg-surface-2 p-3">
        <p class="mb-2 text-[12px] font-medium text-text-strong">
          {{ ui.roleplayEnabled ? '关掉之后会发生什么' : '当前是 Agent 模式' }}
        </p>
        <ul class="space-y-1">
          <li v-for="(item, index) in affected" :key="item" class="stagger-rise flex items-start gap-1.5 text-[11.5px] leading-relaxed text-muted" :style="{ '--i': index }">
            <Icon name="check" :size="12" class="mt-0.5 shrink-0 text-accent" />
            <span>{{ item }}</span>
          </li>
        </ul>
      </div>
    </SettingsCard>
  </div>
</template>
