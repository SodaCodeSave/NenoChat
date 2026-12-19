<script setup lang="ts">
import { worldActionError } from './world-action-error'
import Select from '@/components/ui/form/Select.vue'
import { computed, ref, watch } from 'vue'
import type { WorldMapView, WorldInventoryItemView } from '@nenochat/shared'
import { worldApi } from '@/api/world'

const props = defineProps<{ map: WorldMapView; items: WorldInventoryItemView[] }>()
const emit = defineEmits<{ changed: [] }>()
const home = ref('')
const actor = ref('')
const data = ref<Awaited<ReturnType<typeof worldApi.households>>>({ households: [], items: [] })
const busy = ref(false)
const message = ref('')
const player = computed(() => props.map.actors.find((a) => a.isSelf))
const homes = computed(() => props.map.locations.filter((l) => l.kind === 'home' && props.map.actors.some((a) => a.homeLocationId === l.id && a.housingTenure === 'owned')))
async function refresh() {
  try { data.value = await worldApi.households(props.map.world.id) } catch { message.value = '无法读取共同住所' }
}
watch(() => props.map.world.id, refresh, { immediate: true })
async function invite() {
  if (!player.value || !home.value || !actor.value || busy.value) return
  busy.value = true
  try {
    await worldApi.inviteHousehold(props.map.world.id, { homeId: home.value, playerId: player.value.id, actorId: actor.value })
    message.value = '邀请已发出，等待角色在聊天中回应；双方位置不会改变。'
    await refresh()
  } catch (e) { message.value = worldActionError(e) } finally { busy.value = false }
}
async function transfer(householdId: string, itemKey: string, storage: 'decoration' | 'locker', direction: 'put' | 'take') {
  if (busy.value) return
  busy.value = true
  try {
    await worldApi.householdItem(props.map.world.id, householdId, { itemKey, quantity: 1, storage, direction })
    await refresh()
    emit('changed')
    message.value = '物品已移动'
  } catch (e) { message.value = worldActionError(e) } finally { busy.value = false }
}
async function retire(householdId: string, accepted: boolean) {
  if (busy.value || !window.confirm(accepted ? '结束同住？摆放和储物柜中的物品将返回你的背包。' : '撤回这条同住邀请？')) return
  busy.value = true
  try {
    const result = await worldApi.retireHousehold(props.map.world.id, householdId, accepted ? 'accepted' : 'pending')
    await refresh()
    emit('changed')
    message.value = result.response === 'ended' ? '同住已结束，物品已返回背包' : '邀请已撤回'
  } catch (e) { message.value = worldActionError(e) } finally { busy.value = false }
}
</script>

<template>
  <section class="rounded-xl bg-surface-2 px-3 py-2.5" aria-label="一起生活">
    <h2 class="text-[13px] font-medium">一起生活</h2>
    <p class="mt-1 text-xs text-muted">选择自有住所和角色，邀请不会改变双方位置或住所。</p>
    <p class="mt-1 text-xs text-muted">接受后角色会将这里登记为日常住所，不会立即移动。目前仅支持你通过此面板存取自己的背包；角色可在聊天中回应邀请并看见家中的布置。</p>
    <form class="mt-2 space-y-2 text-xs" @submit.prevent="invite">
      <div class="space-y-1"><span class="text-[12px] text-muted">住所</span><Select :model-value="home || null" :options="homes.map(h => ({ value: h.id, label: h.name }))" placeholder="选择住所" size="sm" aria-label="共同住所" @update:model-value="value => home = String(value ?? '')" /></div>
      <div class="space-y-1"><span class="text-[12px] text-muted">同住人</span><Select :model-value="actor || null" :options="map.actors.filter(a => !a.isSelf && a.kind === 'ai').map(a => ({ value: a.id, label: a.name }))" placeholder="选择角色" size="sm" aria-label="同住者" @update:model-value="value => actor = String(value ?? '')" /></div>
      <button :disabled="busy || !home || !actor" type="submit" class="underline">发送邀请</button>
    </form>
    <div v-for="h in data.households" :key="h.id" class="mt-3 border-t border-line pt-2 text-xs">
      <div class="flex flex-wrap items-center gap-2"><p>{{ map.locations.find(l => l.id === h.home_location_id)?.name }} · {{ map.actors.find(a => a.id === h.invited_actor_id)?.name }} · {{ ({ accepted: '同住已生效', declined: '已拒绝', pending: '等待角色回应', withdrawn: '已撤回', ended: '已结束' })[h.response] }}</p>
      <button v-if="h.response === 'pending' || h.response === 'accepted'" :disabled="busy" class="underline" @click="retire(h.id, h.response === 'accepted')">{{ h.response === 'pending' ? '撤回邀请' : '结束同住' }}</button></div>
      <template v-if="h.response === 'accepted'">
        <p class="mt-2">背包物品</p>
        <p v-for="item in items" :key="item.key">{{ item.name }} × {{ item.quantity }} <button :disabled="busy" class="underline" @click="transfer(h.id, item.key, 'decoration', 'put')">摆放</button> <button :disabled="busy" class="underline" @click="transfer(h.id, item.key, 'locker', 'put')">存入储物柜</button></p>
        <p class="mt-2">布置与储物柜</p>
        <p v-for="item in data.items.filter(i => i.household_id === h.id)" :key="item.item_key + item.storage">{{ item.storage === 'decoration' ? '摆放' : '储物柜' }}：{{ item.name }} × {{ item.quantity }} <button :disabled="busy" class="underline" @click="transfer(h.id, item.item_key, item.storage, 'take')">取回</button></p>
      </template>
    </div>
    <p v-if="message" role="status" class="mt-2 text-xs">{{ message }}</p>
  </section>
</template>
