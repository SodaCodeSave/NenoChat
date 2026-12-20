<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { worldApi } from '@/api/world'
import TextInput from '@/components/ui/form/TextInput.vue'
import Select from '@/components/ui/form/Select.vue'
import Button from '@/components/ui/form/Button.vue'
const props = defineProps<{ worldId: string; actors: Array<{ id: string; name: string }> }>()
const items = ref<Awaited<ReturnType<typeof worldApi.agreements>>['agreements']>([])
const actorId = ref(''), text = ref(''), kind = ref<'ritual' | 'preference'>('ritual'), error = ref(''), busy = ref(false)
const actorOptions = computed(() => props.actors.map((a) => ({ value: a.id, label: a.name })))
let request = 0
async function load() {
  const id = props.worldId, current = ++request
  try { const result = await worldApi.agreements(id); if (id === props.worldId && current === request) items.value = result.agreements }
  catch { if (id === props.worldId && current === request) error.value = '无法读取约定' }
}
async function act(fn: () => Promise<unknown>) {
  if (busy.value) return
  busy.value = true; error.value = ''
  try { await fn(); await load() } catch { error.value = '操作失败，请重试' } finally { busy.value = false }
}
watch(() => props.worldId, () => { items.value = []; actorId.value = ''; text.value = ''; error.value = ''; void load() }, { immediate: true })
</script>
<template>
  <details class="world-info-block text-[13px]" @toggle="load">
    <summary class="cursor-pointer font-medium text-text-strong">与角色的约定</summary>
    <p class="mt-2 text-[12px] text-muted">提出后等待角色在聊天中自行回应；不会自动安排活动。</p>
    <form class="mt-1.5 flex flex-wrap gap-1.5" @submit.prevent="act(async () => { await worldApi.createAgreement(worldId, { actorId, kind, text }); text = '' })">
      <Select v-model="actorId" :options="actorOptions" placeholder="选择角色" size="sm" aria-label="选择角色" />
      <select v-model="kind" aria-label="约定类型"><option value="ritual">仪式</option><option value="preference">偏好</option></select>
      <TextInput v-model="text" required :maxlength="120" placeholder="例如：有空时一起晚间散步" aria-label="约定内容" size="sm" class="min-w-0 flex-1" />
      <Button icon="plus" type="submit" size="sm" variant="secondary" :disabled="busy || !actorId">提出</Button>
    </form>
    <p v-if="error" role="alert" class="mt-2 text-danger">{{ error }}</p>
    <ul class="mt-1.5 flex flex-col gap-1">
      <li v-for="item in items" :key="item.id" class="flex items-center gap-2 text-[12px]">
        <span class="flex-1">{{ actors.find(a => a.id === item.actorId)?.name ?? '角色' }} · {{ item.kind === 'ritual' ? '仪式' : '偏好' }} · {{ item.text }} · {{ { pending: '等待回应', accepted: '已接受', declined: '已拒绝', revoked: '已撤回' }[item.response] }}</span>
        <button v-if="item.response !== 'revoked'" :disabled="busy" class="press rounded-lg px-2 py-1 text-muted" @click="act(() => worldApi.revokeAgreement(worldId, item.id))">撤回</button>
      </li>
    </ul>
  </details>
</template>
