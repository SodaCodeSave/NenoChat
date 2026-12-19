<script setup lang="ts">
import { worldActionError } from './world-action-error'
import { computed, ref } from 'vue'
import type { WorldMapView, WorldActorView } from '@nenochat/shared'
import { worldApi } from '@/api/world'
import NumberInput from '@/components/ui/form/NumberInput.vue'
import Select from '@/components/ui/form/Select.vue'

const props = defineProps<{ map: WorldMapView }>()
const emit = defineEmits<{ changed: [] }>()
const NO_HOME = '__none__'
const editing = ref<string | null>(null)
const home = ref(NO_HOME)
const selectedHomeId = computed(() => (home.value === NO_HOME ? '' : home.value))
const tenure = ref<string>('unset')
const homeOptions = computed(() => [
  { value: NO_HOME, label: '未分配' },
  ...props.map.locations.filter((row) => row.kind === 'home').map((row) => ({ value: row.id, label: row.name })),
])
const tenureOptions = [
  { value: 'unset', label: '未设定' },
  { value: 'rented', label: '租住' },
  { value: 'owned', label: '自有' },
]
const rent = ref<number | null>(null)
const error = ref('')
const saving = ref(false)
function edit(person: WorldActorView): void {
  editing.value = person.id
  home.value = person.homeLocationId || NO_HOME
  tenure.value = person.housingTenure ?? 'unset'
  rent.value = person.housingRent ?? null
  error.value = ''
}
async function save(): Promise<void> {
  if (!editing.value) return
  if (selectedHomeId.value && tenure.value === 'rented' && (rent.value === null || !Number.isInteger(rent.value) || rent.value < 0 || rent.value > 2147483647)) {
    error.value = '请输入非负整数月租'
    return
  }
  saving.value = true
  error.value = ''
  try {
    const selectedTenure = selectedHomeId.value && tenure.value !== 'unset' ? (tenure.value as 'rented' | 'owned') : null
    await worldApi.updateHousing(props.map.world.id, editing.value, {
      homeLocationId: selectedHomeId.value || null,
      tenure: selectedTenure,
      rent: selectedTenure === 'rented' ? rent.value : null,
      rentPeriod: selectedTenure === 'rented' ? 'monthly' : null,
    })
    editing.value = null
    emit('changed')
  } catch (e) {
    error.value = worldActionError(e)
  } finally { saving.value = false }
}
</script>

<template>
  <section class="world-info-block" aria-label="人物住房">
    <p class="text-[13px] font-medium text-text-strong">人物住房</p>
    <ul class="mt-1 space-y-1.5">
      <li v-for="person in map.actors" :key="person.id" class="text-[12px] text-text">
        <div class="flex items-center justify-between gap-2">
          <span>{{ person.name }} <span class="text-muted">{{ person.isSelf ? '（你）' : person.role }}</span></span>
          <button type="button" class="press text-accent" :aria-label="`编辑${person.name}的住房`" @click="edit(person)">编辑住房</button>
        </div>
        <p class="mt-1 text-muted">住所：{{ person.homeLocationName ?? '未分配' }}<template v-if="person.homeLocationId"> · {{ person.housingTenure === 'owned' ? '自有' : person.housingTenure === 'rented' ? '租住' : '产权未设定' }}<template v-if="person.housingTenure === 'rented'"> · 月租 {{ person.housingRent }} {{ map.world.currency }} / 月</template></template></p>
        <form v-if="editing === person.id" class="mt-1.5 space-y-1.5" @submit.prevent="save">
          <div class="flex items-center gap-2 text-[12px] text-text"><span>住所</span>
            <Select v-model="home" :options="homeOptions" size="sm" aria-label="住所" />
          </div>
          <div v-if="home !== NO_HOME" class="flex items-center gap-2 text-[12px] text-text"><span>居住方式</span>
            <Select v-model="tenure" :options="tenureOptions" size="sm" aria-label="居住方式" />
          </div>
          <div v-if="home !== NO_HOME && tenure === 'rented'" class="flex items-center gap-2 text-[12px] text-text"><span>月租（{{ map.world.currency }} / 月）</span>
            <NumberInput v-model="rent" :min="0" :max="2147483647" size="sm" aria-label="月租" />
          </div>
          <p v-if="error" role="alert" class="text-[12px] text-danger">{{ error }}</p>
          <button type="submit" :disabled="saving" class="press mr-3 rounded-lg bg-accent-soft px-2 py-1 text-[12px] text-accent disabled:opacity-40">保存</button><button type="button" class="press rounded-lg px-2 py-1 text-[12px] text-muted" @click="editing = null">取消</button>
        </form>
      </li>
    </ul>
  </section>
</template>
