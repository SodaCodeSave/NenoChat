<script setup lang="ts">
import { computed, ref } from 'vue'
import type { WorldInventoryItemView, WorldMapView } from '@nenochat/shared'
import { worldApi } from '@/api/world'
import NumberInput from '@/components/ui/form/NumberInput.vue'
import Select from '@/components/ui/form/Select.vue'

const props = defineProps<{ worldId: string; map: WorldMapView; items: WorldInventoryItemView[] }>()
const emit = defineEmits<{ changed: [] }>()
const selected = ref<WorldInventoryItemView | null>(null)
const action = ref<'consume' | 'give'>('consume')
const target = ref('')
const note = ref('')
const quantity = ref(1)
const pending = ref(false)
const message = ref('')
let nonce = ''
const nearby = computed(() => {
  const self = props.map.actors.find((a) => a.isSelf)
  return self?.locationId ? props.map.actors.filter((a) => !a.isSelf && a.locationId === self.locationId && a.activityKind !== 'gone') : []
})
const nearbyOptions = computed(() => nearby.value.map((actor) => ({ value: actor.id, label: actor.name })))
function choose(item: WorldInventoryItemView, next: 'consume' | 'give') {
  selected.value = item
  action.value = next
  target.value = ''
  note.value = ''
  quantity.value = 1
  nonce = crypto.randomUUID()
  message.value = ''
}
async function confirm() {
  if (!selected.value || pending.value || !Number.isInteger(quantity.value) || quantity.value < 1 || quantity.value > selected.value.quantity || (action.value === 'give' && !target.value)) return
  pending.value = true
  try {
    const result = await worldApi.inventoryAction(props.worldId, { itemKey: selected.value.key, quantity: quantity.value, action: action.value, ...(action.value === 'give' ? { targetActorId: target.value, ...(note.value.trim() ? { note: note.value.trim() } : {}) } : {}), clientNonce: nonce })
    message.value = result.summary
    selected.value = null
    emit('changed')
  } catch {
    message.value = '操作未完成，请检查数量和对方位置；旧版服务器可能暂不支持此操作。'
  } finally { pending.value = false }
}
</script>

<template>
  <section class="world-info-block" aria-label="背包">
    <h2 class="text-[13px] font-medium text-text-strong">背包</h2>
    <p v-if="!items.length" class="mt-1 text-[12px] text-muted">背包是空的</p>
    <ul v-else class="mt-1 flex flex-col gap-1">
      <li v-for="item in items" :key="item.key" class="flex items-center justify-between gap-2 text-[12px] text-text">
        <span class="min-w-0 truncate">{{ item.name }} × {{ item.quantity }}</span>
        <span class="flex shrink-0 items-center gap-2">
          <button v-if="item.kind === 'food' || item.kind === 'drink'" type="button" class="press text-accent" @click="choose(item, 'consume')">{{ item.kind === 'food' ? '吃' : '喝' }}</button>
          <button type="button" class="press text-accent" @click="choose(item, 'give')">赠送</button>
        </span>
      </li>
    </ul>
    <div v-if="selected" class="mt-1.5 flex flex-col gap-1.5 rounded-lg bg-raised px-2 py-1.5 text-[12px]">
      <p class="text-text">确认{{ action === 'give' ? '赠送' : (selected.kind === 'drink' ? '饮用' : '食用') }} {{ selected.name }}</p>
      <div class="flex items-center gap-2 text-muted"><span>数量</span> <NumberInput v-model="quantity" :min="1" :max="selected.quantity" size="sm" aria-label="数量" /></div>
      <div v-if="action === 'give'" class="flex items-center gap-2 text-muted"><span>赠送给</span> <Select v-model="target" :options="nearbyOptions" placeholder="选择同地点的人" size="sm" aria-label="赠送对象" /></div>
      <label v-if="action === 'give'" class="flex flex-col gap-1 text-muted">附言（可选，最多 120 字）<textarea v-model="note" maxlength="120" aria-label="赠礼附言" class="rounded bg-surface px-2 py-1 text-text" /></label>
      <div class="flex items-center gap-3">
        <button type="button" :disabled="pending || (action === 'give' && !target)" class="press rounded-lg bg-accent px-3 py-1.5 font-medium text-accent-text disabled:opacity-40" @click="confirm">确认</button>
        <button type="button" :disabled="pending" class="press rounded-lg px-3 py-1.5 text-muted" @click="selected = null">取消</button>
      </div>
    </div>
    <p v-if="message" role="status" class="mt-1 text-[12px] text-muted">{{ message }}</p>
  </section>
</template>
