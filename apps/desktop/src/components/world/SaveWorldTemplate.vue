<script setup lang="ts">
import { ref } from 'vue'
import type { WorldDefinition } from '@nenochat/shared'
import { useAuthStore } from '@/stores/auth'
import { saveWorldTemplate } from './saved-templates'

const props = defineProps<{ definition: WorldDefinition; disabled?: boolean }>()
const emit = defineEmits<{ saved: [] }>()
const auth = useAuthStore()
const name = ref('')
const message = ref('')
function save(): void {
  if (!auth.draftOwner) { message.value = '请先登录当前服务器'; return }
  try {
    saveWorldTemplate(auth.draftOwner, name.value, props.definition)
    emit('saved')
    name.value = ''
    message.value = '模板已保存在此设备；库存重置为不限量、商品重新上架'
  } catch (error) {
    message.value = error instanceof Error ? error.message : '模板保存失败'
  }
}
</script>
<template>
  <section class="rounded-xl bg-surface-2 px-3.5 py-3">
    <p class="text-[13px] font-medium text-text-strong">保存为本地模板</p>
    <p class="mt-1 text-[11px] text-muted">保存当前草稿，供此设备上的当前账号和服务器使用；不包含聊天、余额或现有库存，商品会重新上架。</p>
    <div class="mt-2 flex flex-wrap gap-2">
      <input v-model="name" aria-label="模板名称" maxlength="40" placeholder="模板名称" class="rounded-lg bg-surface px-2 py-1 text-text" />
      <button type="button" class="rounded-lg bg-surface-3 px-3 py-1 text-text disabled:opacity-40" :disabled="disabled || !name.trim() || !auth.draftOwner" @click="save">保存模板</button>
    </div>
    <p v-if="message" role="status" class="mt-1 text-[11px] text-muted">{{ message }}</p>
  </section>
</template>
