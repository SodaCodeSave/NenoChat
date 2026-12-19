<script setup lang="ts">
import Dialog from '@/components/ui/form/Dialog.vue'
import Icon from '@/components/ui/Icon.vue'
import Button from '@/components/ui/form/Button.vue'
import BetaTag from './BetaTag.vue'
import { NENO_WORLD_NAME } from './branding'

/**
 * 第一次进 NenoWorld 的引导。
 * 只讲四件最容易被误解的事：时间是真的、钱是真的、操作在聊天里、城市能自己改。
 * 不做分步教程——用户看完就知道该去哪儿点。
 */
const open = defineModel<boolean>('open', { default: false })

const emit = defineEmits<{ close: [] }>()

function dismiss(): void {
  open.value = false
  emit('close')
}

const POINTS = [
  {
    icon: 'clock' as const,
    title: '时间和现实同步',
    body: '店铺营业和角色作息按世界时间走。默认同步现实，也可以在地图上切到虚拟时间。',
  },
  {
    icon: 'wallet' as const,
    title: '钱和货都是真的',
    body: '价格存在城里，店员照着报价、买单当场扣款；余额不够就是买不了，谁也不能假装成交。',
  },
  {
    icon: 'message' as const,
    title: '在聊天里操作',
    body: '说「去便利店」「@周叔 拿瓶水」「我去上班」，这些都会在世界里真的发生，不只是嘴上说说。',
  },
  {
    icon: 'globe' as const,
    title: '城市可以自己改',
    body: '城市页右上角能进地图：拖方块摆位置、改店名和价格、加店员和岗位。',
  },
]
</script>

<template>
  <Dialog
    v-model:open="open"
    :title="`欢迎来到 ${NENO_WORLD_NAME}`"
    description="聊天仍然是主界面；城市是它旁边的一个观察层，用来让角色有真实的生活。"
    width="lg"
  >
    <div class="mb-3">
      <BetaTag />
    </div>

    <ul class="flex flex-col gap-2.5">
      <li v-for="point in POINTS" :key="point.title" class="flex gap-2.5 rounded-lg bg-surface-2 px-3 py-2.5">
        <span class="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-md bg-accent-soft text-accent">
          <Icon :name="point.icon" :size="13" />
        </span>
        <div class="min-w-0">
          <p class="text-[12.5px] font-medium text-text-strong">{{ point.title }}</p>
          <p class="mt-0.5 text-[11.5px] leading-relaxed text-muted">{{ point.body }}</p>
        </div>
      </li>
    </ul>

    <p class="mt-3 px-1 text-[11px] leading-relaxed text-muted">
      NenoWorld 还是 Beta。不想用可以在「设置 → NenoWorld」里彻底关掉，城市数据会留着。
    </p>

    <template #footer>
        <Button icon="close" variant="ghost" size="sm" @click="dismiss">以后再说</Button>
        <Button icon="check" size="sm" @click="dismiss">知道了</Button>
    </template>
  </Dialog>
</template>
