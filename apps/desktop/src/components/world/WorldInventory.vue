<script setup lang="ts">
import { computed, ref } from 'vue'
import type { WorldInventoryItemView, WorldMapView } from '@nenochat/shared'
import { worldApi } from '@/api/world'

const props = defineProps<{ worldId: string; map: WorldMapView; items: WorldInventoryItemView[] }>()
const emit = defineEmits<{ changed: [] }>()
const selected = ref<WorldInventoryItemView | null>(null)
const action = ref<'consume' | 'give'>('consume')
const target = ref('')
const quantity = ref(1)
const pending = ref(false)
const message = ref('')
let nonce = ''
const nearby = computed(() => {
  const self = props.map.actors.find((a) => a.isSelf)
  return self?.locationId ? props.map.actors.filter((a) => !a.isSelf && a.locationId === self.locationId && a.activityKind !== 'gone') : []
})
function choose(item: WorldInventoryItemView, next: 'consume' | 'give') {
  selected.value = item
  action.value = next
  target.value = ''
  quantity.value = 1
  nonce = crypto.randomUUID()
  message.value = ''
}
async function confirm() {
  if (!selected.value || pending.value || !Number.isInteger(quantity.value) || quantity.value < 1 || quantity.value > selected.value.quantity || (action.value === 'give' && !target.value)) return
  pending.value = true
  try {
    const result = await worldApi.inventoryAction(props.worldId, { itemKey: selected.value.key, quantity: quantity.value, action: action.value, ...(action.value === 'give' ? { targetActorId: target.value } : {}), clientNonce: nonce })
    message.value = result.summary
    selected.value = null
    emit('changed')
  } catch {
    message.value = '操作未完成，请检查数量和对方位置；旧版服务器可能暂不支持此操作。'
  } finally { pending.value = false }
}
</script>

<template>
  <section class="mb-4 border-b border-line pb-3" aria-label="背包">
    <h2 class="mb-2 text-sm font-medium">背包</h2>
    <p v-if="!items.length" class="text-xs text-muted">背包是空的</p>
    <ul v-else class="space-y-2">
      <li v-for="item in items" :key="item.key" class="text-xs">
        <span>{{ item.name }} × {{ item.quantity }}</span>
        <button v-if="item.kind === 'food' || item.kind === 'drink'" class="ml-2 text-accent" @click="choose(item, 'consume')">{{ item.kind === 'food' ? '吃' : '喝' }}</button>
        <button class="ml-2 text-accent" @click="choose(item, 'give')">赠送</button>
      </li>
    </ul>
    <div v-if="selected" class="mt-3 space-y-2 text-xs">
      <p>确认{{ action === 'give' ? '赠送' : (selected.kind === 'drink' ? '饮用' : '食用') }} {{ selected.name }}</p>
      <label>数量 <input v-model.number="quantity" type="number" min="1" :max="selected.quantity" class="w-16 text-text" /></label>
      <label v-if="action === 'give'">赠送给 <select v-model="target" class="text-text"><option value="">选择同地点的人</option><option v-for="actor in nearby" :key="actor.id" :value="actor.id">{{ actor.name }}</option></select></label>
      <div><button :disabled="pending || (action === 'give' && !target)" class="mr-3 text-accent" @click="confirm">确认</button><button :disabled="pending" @click="selected = null">取消</button></div>
    </div>
    <p v-if="message" role="status" class="mt-2 text-xs text-muted">{{ message }}</p>
  </section>
</template>
