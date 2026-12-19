<script setup lang="ts">
import { ref } from 'vue'
import type { WorldMapView, WorldActorView } from '@nenochat/shared'
import { worldApi } from '@/api/world'

const props = defineProps<{ map: WorldMapView }>()
const emit = defineEmits<{ changed: [] }>()
const editing = ref<string | null>(null)
const home = ref('')
const tenure = ref<'unset' | 'rented' | 'owned'>('unset')
const rent = ref<number | null>(null)
const error = ref('')
const saving = ref(false)
function edit(person: WorldActorView): void {
  editing.value = person.id
  home.value = person.homeLocationId ?? ''
  tenure.value = person.housingTenure ?? 'unset'
  rent.value = person.housingRent ?? null
  error.value = ''
}
async function save(): Promise<void> {
  if (!editing.value) return
  if (home.value && tenure.value === 'rented' && (rent.value === null || !Number.isInteger(rent.value) || rent.value < 0 || rent.value > 2147483647)) {
    error.value = '请输入非负整数月租'
    return
  }
  saving.value = true
  error.value = ''
  try {
    const selectedTenure = home.value && tenure.value !== 'unset' ? tenure.value : null
    await worldApi.updateHousing(props.map.world.id, editing.value, {
      homeLocationId: home.value || null,
      tenure: selectedTenure,
      rent: selectedTenure === 'rented' ? rent.value : null,
      rentPeriod: selectedTenure === 'rented' ? 'monthly' : null,
    })
    editing.value = null
    emit('changed')
  } catch {
    error.value = '保存失败，请重试'
  } finally { saving.value = false }
}
</script>

<template>
  <section class="rounded-xl bg-surface-2 px-3 py-2.5" aria-label="人物住房">
    <p class="text-[13px] font-medium text-text-strong">人物住房</p>
    <ul class="mt-2 space-y-3">
      <li v-for="person in map.actors" :key="person.id" class="text-[12px] text-text">
        <div class="flex items-center justify-between gap-2">
          <span>{{ person.name }} <span class="text-muted">{{ person.isSelf ? '（你）' : person.role }}</span></span>
          <button type="button" class="text-primary underline" :aria-label="`编辑${person.name}的住房`" @click="edit(person)">编辑住房</button>
        </div>
        <p class="mt-1 text-muted">住所：{{ person.homeLocationName ?? '未分配' }}<template v-if="person.homeLocationId"> · {{ person.housingTenure === 'owned' ? '自有' : person.housingTenure === 'rented' ? '租住' : '产权未设定' }}<template v-if="person.housingTenure === 'rented'"> · 月租 {{ person.housingRent }} {{ map.world.currency }} / 月</template></template></p>
        <form v-if="editing === person.id" class="mt-2 space-y-2" @submit.prevent="save">
          <label class="block">住所
            <select v-model="home" class="ml-2 bg-surface" aria-label="住所">
              <option value="">未分配</option>
              <option v-for="location in map.locations.filter(row => row.kind === 'home')" :key="location.id" :value="location.id">{{ location.name }}</option>
            </select>
          </label>
          <label v-if="home" class="block">居住方式
            <select v-model="tenure" class="ml-2 bg-surface" aria-label="居住方式">
              <option value="unset">未设定</option><option value="rented">租住</option><option value="owned">自有</option>
            </select>
          </label>
          <label v-if="home && tenure === 'rented'" class="block">月租（{{ map.world.currency }} / 月）
            <input v-model.number="rent" type="number" min="0" max="2147483647" step="1" required class="ml-2 w-24 bg-surface" aria-label="月租" />
          </label>
          <p v-if="error" role="alert">{{ error }}</p>
          <button type="submit" :disabled="saving" class="mr-3 underline">保存</button><button type="button" @click="editing = null">取消</button>
        </form>
      </li>
    </ul>
  </section>
</template>
