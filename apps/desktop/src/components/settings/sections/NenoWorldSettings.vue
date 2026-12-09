<script setup lang="ts">
import { ref } from 'vue'
import Icon from '@/components/ui/Icon.vue'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import SettingRow from '@/components/ui/form/SettingRow.vue'
import Switch from '@/components/ui/form/Switch.vue'
import BetaTag from '@/components/world/BetaTag.vue'
import { NENO_WORLD_NAME } from '@/components/world/branding'
import { useUiStore } from '@/stores/ui'

/**
 * NenoWorld（Beta）总开关。
 * 关掉之后：导航入口隐藏、/world 路由回首页、聊天不再注入世界状态与工具。
 * 城市数据不删，重新打开还能接着用。
 */
const ui = useUiStore()

const pending = ref(false)

async function toggle(next: boolean): Promise<void> {
  pending.value = true
  try {
    ui.setNenoWorldEnabled(next)
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <div>
    <SettingsCard
      id="neno-world"
      :title="`${NENO_WORLD_NAME} 功能开关`"
      description="一个跟着现实时间走的城市：角色有位置、工作与钱包，买东西真的扣钱"
      icon="globe"
    >
      <template #badge>
        <BetaTag class="ml-1 align-[1px]" />
      </template>

      <SettingRow
        label="启用 NenoWorld"
        description="关掉后导航里看不到入口，聊天里也不会再出现位置、余额、买卖这些内容；城市数据会留着"
        for-id="neno-world-toggle"
      >
        <Switch
          id="neno-world-toggle"
          :model-value="ui.nenoWorldEnabled"
          :disabled="pending"
          @update:model-value="toggle"
        />
      </SettingRow>

      <SettingRow
        label="重新播放引导"
        description="第一次进 NenoWorld 时会弹一次使用说明，想再看一遍可以在这里重置"
      >
        <button
          type="button"
          class="flex items-center gap-1 rounded-lg bg-surface-3 px-2.5 py-1.5 text-[12px] text-text transition-colors hover:bg-surface-3/70 disabled:opacity-50"
          :disabled="!ui.nenoWorldEnabled"
          @click="ui.resetNenoWorldIntro()"
        >
          <Icon name="refresh" :size="13" />
          下次进入时再弹一次
        </button>
      </SettingRow>

      <p class="mt-3 px-1 text-[11px] leading-relaxed text-muted">
        NenoWorld 还在 Beta：设定、交易与排班都在打磨，出问题可以直接关掉，不影响正常聊天。
      </p>
    </SettingsCard>
  </div>
</template>
