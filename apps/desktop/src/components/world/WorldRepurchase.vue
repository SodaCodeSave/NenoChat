<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { WorldBusinessView } from '@nenochat/shared'
import { useWorldStore } from '@/stores/world'

const props = defineProps<{ worldId: string; business: WorldBusinessView; currency: string; locationId: string | null; balance: number | null; productId?: string; locationName?: string }>()
const world = useWorldStore()
const product = computed(() => props.business.products.find((item) => item.id === (props.productId ?? props.business.lastPurchaseProductId)))
const draft = ref<{ id: string; price: number; locationId: string; nonce: string } | null>(null)
const busy = ref(false)
const feedback = ref('')
const blocked = computed(() => {
  const item = product.value
  if (!item || !item.onSale) return '商品已下架'
  if (item.soldOut || item.stock === 0) return '暂时售罄'
  if (!props.business.open) return '店铺未营业'
  if (props.locationId !== props.business.locationId) return '到店后可复购'
  if (props.balance == null) return '无法读取余额'
  if (props.balance < item.price) return '余额不足'
  return null
})
watch(() => [props.worldId, props.business.id, product.value?.id, product.value?.price] as const, (next, prev) => {
  if (next.some((value, index) => value !== prev[index])) draft.value = null
})
function review(): void {
  const item = product.value
  if (item && !blocked.value && !busy.value) {
    feedback.value = ''
    draft.value = { id: item.id, price: item.price, locationId: props.business.locationId, nonce: crypto.randomUUID() }
  }
}
async function confirm(): Promise<void> {
  const purchase = draft.value
  const id = props.worldId
  if (!purchase || busy.value || blocked.value || purchase.id !== product.value?.id || purchase.price !== product.value?.price) return
  busy.value = true
  try {
    const result = await world.purchase(id, { productId: purchase.id, quantity: 1, clientNonce: purchase.nonce, expectedUnitPrice: purchase.price, requiredLocationId: purchase.locationId })
    if (id !== props.worldId) return
    if (!result) { feedback.value = '未收到结果，可确认重试，不会重复扣款。'; return }
    draft.value = null
    feedback.value = result.ok ? '购买成功，已放进背包。' : (result.detail || '未购买，请查看库存和余额。')
    if (result.ok) await world.loadTransactions(id)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="mt-1.5 rounded-lg bg-raised px-2 py-0.5 text-[12px]">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span>{{ productId ? '购买' : '上次买过' }}：{{ product?.name ?? '已下架商品' }}<template v-if="productId && product"> · {{ product.price }} {{ currency }}</template></span>
      <button v-if="!draft && !blocked" type="button" class="press min-h-11 px-2 text-accent" :disabled="busy" @click="review">{{ productId ? '购买' : '再买一次' }}</button>
      <span v-else-if="blocked" class="text-muted">{{ blocked }}</span>
    </div>
    <div v-if="draft" class="flex flex-wrap items-center gap-2" aria-label="确认复购">
      <span>{{ locationName ?? business.name }} · 1 件 · {{ draft.price }} {{ currency }}</span>
      <button type="button" class="press min-h-11 rounded-lg bg-accent-soft px-2 text-accent" :disabled="busy || !!blocked" @click="confirm">确认购买</button>
      <button type="button" class="press min-h-11 px-2 text-muted" :disabled="busy" @click="draft = null">取消</button>
    </div>
    <p v-if="feedback" role="status" class="text-muted">{{ feedback }}</p>
  </div>
</template>
