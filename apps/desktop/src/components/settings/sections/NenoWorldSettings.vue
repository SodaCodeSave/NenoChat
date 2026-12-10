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

/** 行为细分开关：总开关关掉时一起禁用，但不改它们的值，重新打开还是原样 */
const behaviorRows = [
  {
    key: 'routines',
    label: '让居民自己过日子',
    description: '角色按作息自己走动：清晨散步、白天在店里或街上、夜里回家。关掉后只在排班与你的带领下移动',
  },
  {
    key: 'needs',
    label: '居民会饿也会困',
    description: '角色有身体状态：饿了会自己去店里买吃的，身上没钱就饿着、开口跟你要；困了回家睡觉。关掉后只按作息走动',
  },
  {
    key: 'fullShiftWage',
    label: '干满一班就发整班工资',
    description: '离开工作地点只是暂停计时，不用在店里干等；关掉后离开当场按在岗分钟结账',
  },
  {
    key: 'gossip',
    label: '居民会互相传话',
    description: '同一地点发生的事会被在场的人听见，遇到别人时转述出去。关掉后对话不留痕、也不传播',
  },
  {
    key: 'npcCustomers',
    label: '店里有路人光顾',
    description: '规则驱动的顾客会进店买东西，店主不在也能有流水；关掉后只有真人成交',
  },
  {
    key: 'eventCleanup',
    label: '只保留最近七天的事',
    description: '镇上的事件七天自动清理，避免越攒越多；关掉后永久保留，库会一直涨',
  },
] as const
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
        v-for="row in behaviorRows"
        :key="row.key"
        :label="row.label"
        :description="row.description"
        :for-id="`world-${row.key}-toggle`"
      >
        <Switch
          :id="`world-${row.key}-toggle`"
          :model-value="ui.worldBehavior[row.key]"
          :disabled="!ui.nenoWorldEnabled"
          @update:model-value="(next: boolean) => ui.setWorldBehavior(row.key, next)"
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
