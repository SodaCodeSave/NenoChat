<script setup lang="ts">
import { ref } from 'vue'
import type { Message } from '@nenochat/shared'
import { worldApi } from '@/api/world'

const props = defineProps<{ message: Message }>()
const options = ref<Array<{ name: string; location: string }> | null>(null)
const loading = ref(false)
const error = ref(false)
async function showOptions() {
  const suggestion = props.message.meta?.worldActionSuggestion
  if (!suggestion || suggestion.kind !== 'open_shops' || loading.value) return
  loading.value = true
  error.value = false
  try { options.value = (await worldApi.receiptOptions(suggestion.worldId, props.message.id)).options }
  catch { error.value = true }
  finally { loading.value = false }
}
</script>

<template>
  <div class="text-center text-xs text-muted">
    <button type="button" class="underline underline-offset-2" :disabled="loading" @click="showOptions">看看还开着的店</button>
    <p v-if="error">暂时无法查看，请重试</p>
    <p v-else-if="options && !options.length">现在没有营业中的店</p>
    <ul v-else-if="options" aria-label="营业中的店">
      <li v-for="(option, index) in options" :key="index">{{ option.name }} · {{ option.location }}</li>
    </ul>
  </div>
</template>
