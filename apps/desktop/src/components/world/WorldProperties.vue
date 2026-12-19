<script setup lang="ts">
import Select from '@/components/ui/form/Select.vue'
import { ref, watch } from 'vue'
import type { WorldMapView } from '@nenochat/shared'
import { worldApi, type PropertyListing, type PropertyClaim } from '@/api/world'
const props = defineProps<{ map: WorldMapView }>()
const emit = defineEmits<{ changed: [] }>()
const listings = ref<PropertyListing[]>([]), claims = ref<PropertyClaim[]>([])
const selected = ref<Record<string, string>>({}), pending = ref(''), error = ref('')
async function refresh() {
  const id = props.map.world.id
  try { const data = await worldApi.properties(id); if (id === props.map.world.id) { listings.value = data.properties; claims.value = data.claims } }
  catch { error.value = '加载挂牌失败' }
}
watch(() => props.map.world.id, () => { listings.value = []; claims.value = []; selected.value = {}; error.value = ''; void refresh() }, { immediate: true })
async function claim(item: PropertyListing) {
  const actor = selected.value[item.id]
  if (!actor) { error.value = '请选择经营角色'; return }
  pending.value = item.id; error.value = ''
  try { await worldApi.claimProperty(props.map.world.id, item.id, actor, { mode: item.mode, amount: item.amount, period: item.period }); await refresh(); emit('changed') }
  catch { error.value = '认领失败，请检查余额和挂牌状态' } finally { pending.value = '' }
}
async function open(item: PropertyClaim) {
  pending.value = item.id; error.value = ''
  try { await worldApi.openProperty(props.map.world.id, item.id); await refresh(); emit('changed') }
  catch { error.value = '开业失败，请刷新后重试' } finally { pending.value = '' }
}
const time = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`
</script>
<template>
  <section class="rounded-xl bg-surface-2 px-3 py-2.5 text-[12px]" aria-label="店铺挂牌">
    <div class="flex justify-between"><strong>店铺挂牌</strong><button type="button" class="underline" @click="refresh">刷新提案</button></div>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="!listings.length && !claims.length">暂无挂牌</p>
    <div v-for="item in listings" :key="item.id" class="mt-2 space-y-1">
      <p>{{ item.name }} · {{ item.mode === 'rent' ? '租赁' : '买断' }} · 一次支付 {{ item.amount }} {{ map.world.currency }}<template v-if="item.period">（挂牌周期 {{ item.period }}）</template></p>
      <Select :model-value="selected[item.id] || null" :options="map.actors.filter(a => a.kind === 'ai').map(a => ({ value: a.id, label: a.name }))" placeholder="选择 AI 角色" size="sm" aria-label="经营角色" @update:model-value="value => selected[item.id] = String(value ?? '')" />
      <button type="button" class="ml-2 underline" :disabled="!!pending" @click="claim(item)">确认认领并支付</button>
    </div>
    <div v-for="item in claims" :key="item.id" class="mt-2 space-y-1">
      <p>{{ item.name }} · {{ item.businessId ? '已开业' : '已认领' }}</p>
      <template v-if="item.proposal"><p>{{ item.proposal.name }} · {{ time(item.proposal.openMinute) }}–{{ time(item.proposal.closeMinute) }}</p><p>{{ item.proposal.products.map(p => `${p.name} ${p.price}`).join('、') }}</p><button v-if="!item.businessId" type="button" class="underline" :disabled="!!pending" @click="open(item)">确认开业</button></template>
      <p v-else>请在聊天中请负责角色提出店铺方案，然后刷新。</p>
    </div>
  </section>
</template>
