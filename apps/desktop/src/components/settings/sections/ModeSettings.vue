<script setup lang="ts">
import Icon from '@/components/ui/Icon.vue'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import SettingRow from '@/components/ui/form/SettingRow.vue'
import Switch from '@/components/ui/form/Switch.vue'
import { useUiStore } from '@/stores/ui'

/**
 * 使用模式总开关：决定这个客户端是「角色扮演聊天」还是「纯 Agent 对话」。
 * 关掉扮演后：AI 对话收敛到一条通用会话，扮演规则不再注入，
 * 角色、表情包、动态与 NenoWorld 入口一起隐藏，新记忆统一写成全局记忆。
 * 角色、剧情与会话本身都留在库里，重新打开就能接着用。
 */
const ui = useUiStore()

const affected = [
  '角色与互动、表情包、动态、NenoWorld 的入口全部隐藏',
  'AI 对话不再扮演，所有 AI 会话收敛成一条通用会话',
  '新沉淀的记忆改为全局记忆，跨会话共享',
  '已有的角色、剧情、世界数据原样保留，重新打开即恢复',
] as const
</script>

<template>
  <div>
    <SettingsCard
      id="mode"
      title="角色扮演"
      description="关掉后这个客户端只做 Agent 对话，不再有角色扮演"
      icon="sparkles"
    >
      <SettingRow
        label="启用角色扮演"
        description="开着时角色会按人设说话、带动作描写，记忆按角色隔离；关掉后一切按普通 AI 助手处理"
        for-id="roleplay-toggle"
      >
        <Switch
          id="roleplay-toggle"
          :model-value="ui.roleplayEnabled"
          @update:model-value="(next: boolean) => ui.setRoleplayEnabled(next)"
        />
      </SettingRow>

      <div class="mt-3 rounded-xl bg-surface-2 p-3">
        <p class="mb-2 text-[12px] font-medium text-text-strong">
          {{ ui.roleplayEnabled ? '关掉之后会发生什么' : '当前是 Agent 模式' }}
        </p>
        <ul class="space-y-1">
          <li v-for="item in affected" :key="item" class="flex items-start gap-1.5 text-[11.5px] leading-relaxed text-muted">
            <Icon name="check" :size="12" class="mt-0.5 shrink-0 text-accent" />
            <span>{{ item }}</span>
          </li>
        </ul>
      </div>
    </SettingsCard>
  </div>
</template>
