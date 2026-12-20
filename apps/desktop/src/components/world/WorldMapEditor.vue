<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import {
  LAYOUT,
  WORLD_BUSINESS_KINDS,
  WORLD_LOCATION_KINDS,
  WORLD_PRODUCT_KINDS,
  layoutIssues,
  snapToGrid,
  type WorldDefinition,
  type WorldDefinitionBusiness,
  type WorldDefinitionJob,
  type WorldDefinitionLocation,
} from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import Field from '@/components/ui/form/Field.vue'
import NumberInput from '@/components/ui/form/NumberInput.vue'
import Select from '@/components/ui/form/Select.vue'
import TextInput from '@/components/ui/form/TextInput.vue'
import Textarea from '@/components/ui/form/Textarea.vue'
import { autoArrange } from '@nenochat/shared'
import {
  LOCATION_PRESETS,
  definitionIssues,
  minuteToTime,
  newBusiness,
  newJob,
  newLocation,
  newPresetLocation,
  newProduct,
  newStaff,
  timeToMinute,
} from './definition-draft'

/**
 * 可视化编辑器：左边是可以拖的城市平面，右边是选中那栋楼的资料。
 * 拖动只改 x/y/w/h，吸附 10px、不许拖出画布——地图视图用的就是同一套坐标。
 */
const props = withDefaults(defineProps<{ disabled?: boolean }>(), { disabled: false })
const definition = defineModel<WorldDefinition>({ required: true })

const KIND_LABEL: Record<string, string> = {
  business: '店铺所在地',
  public: '公共场所',
  home: '住处',
  cafe: '咖啡馆',
  convenience: '便利店',
  restaurant: '餐厅',
  shop: '杂货店',
  drink: '饮品',
  food: '吃的',
  goods: '杂货',
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']

const showPresets = ref(false)
const canvasRef = ref<HTMLElement | null>(null)
const selectedKey = ref<string | null>(definition.value.locations[0]?.key ?? null)
const dragging = ref<{
  key: string
  mode: 'move' | 'resize'
  fromX: number
  fromY: number
  origin: { x: number; y: number; w: number; h: number }
} | null>(null)

const locations = computed(() => definition.value.locations)
const selected = computed(() => locations.value.find((row) => row.key === selectedKey.value) ?? null)
const selectedShop = computed<WorldDefinitionBusiness | null>(() => {
  const location = selected.value
  if (!location) return null
  return definition.value.businesses.find((row) => row.locationKey === location.key) ?? null
})

function setPropertyMode(mode: string): void {
  if (!selected.value) return
  selected.value.propertyTerms = mode === 'buyout' ? { mode: 'buyout', amount: 100 }
    : mode === 'rent' ? { mode: 'rent', amount: 100, period: 'monthly' } : null
}

const issues = computed(() => definitionIssues(definition.value))
/** 有问题的方块描红：直接问 layoutIssues 拿 key，别从文案里反解 */
const layoutIssueKeys = computed(() => new Set(layoutIssues(definition.value.locations).map((row) => row.key)))

const propertyModeOptions = [{ value: 'off', label: '不挂牌' }, { value: 'buyout', label: '买断' }, { value: 'rent', label: '出租' }]
const propertyPeriodOptions = [{ value: 'daily', label: '每天' }, { value: 'weekly', label: '每周' }, { value: 'monthly', label: '每月' }]
function setPropertyPeriod(value: string | number | null): void {
  if (selected.value?.propertyTerms?.mode === 'rent' && (value === 'daily' || value === 'weekly' || value === 'monthly')) selected.value.propertyTerms.period = value
}

const locationKindOptions = WORLD_LOCATION_KINDS.map((kind) => ({ value: kind, label: KIND_LABEL[kind] ?? kind }))
const businessKindOptions = WORLD_BUSINESS_KINDS.map((kind) => ({ value: kind, label: KIND_LABEL[kind] ?? kind }))
const productKindOptions = WORLD_PRODUCT_KINDS.map((kind) => ({ value: kind, label: KIND_LABEL[kind] ?? kind }))

/** 选中、出错、普通三种状态各一套边框，避免两套 border-* 互相覆盖 */
function tileClass(location: WorldDefinitionLocation): Array<string | false> {
  const isSelected = selectedKey.value === location.key
  const broken = hasIssue(location)
  return [
    isSelected ? 'z-10 shadow-[var(--shadow-soft)]' : '',
    broken
      ? 'border-danger'
      : isSelected
        ? 'border-accent'
        : 'border-line hover:bg-raised',
    isSelected ? 'bg-accent-soft/70' : 'bg-surface',
    location.kind === 'business' ? 'text-text-strong' : 'text-muted',
  ]
}

function boxStyle(location: WorldDefinitionLocation): Record<string, string> {
  return {
    left: `${(location.x / LAYOUT.width) * 100}%`,
    top: `${(location.y / LAYOUT.height) * 100}%`,
    width: `${(location.w / LAYOUT.width) * 100}%`,
    height: `${(location.h / LAYOUT.height) * 100}%`,
  }
}

function hasIssue(location: WorldDefinitionLocation): boolean {
  return layoutIssueKeys.value.has(location.key)
}

function pointOf(event: PointerEvent): { x: number; y: number } {
  const rect = canvasRef.value?.getBoundingClientRect()
  if (!rect || rect.width === 0 || rect.height === 0) return { x: 0, y: 0 }
  return {
    x: ((event.clientX - rect.left) / rect.width) * LAYOUT.width,
    y: ((event.clientY - rect.top) / rect.height) * LAYOUT.height,
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function moveByKey(event: KeyboardEvent, location: WorldDefinitionLocation): void {
  if (props.disabled) return
  const delta: Record<string, [number, number]> = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] }
  const step = delta[event.key]
  if (!step) return
  event.preventDefault()
  selectedKey.value = location.key
  location.x = clamp(location.x + step[0], 0, LAYOUT.width - location.w)
  location.y = clamp(location.y + step[1], 0, LAYOUT.height - location.h)
}

function startDrag(event: PointerEvent, location: WorldDefinitionLocation, mode: 'move' | 'resize'): void {
  if (props.disabled) return
  event.preventDefault()
  event.stopPropagation()
  selectedKey.value = location.key
  const point = pointOf(event)
  dragging.value = {
    key: location.key,
    mode,
    fromX: point.x,
    fromY: point.y,
    origin: { x: location.x, y: location.y, w: location.w, h: location.h },
  }
  window.addEventListener('pointermove', onDragMove)
  window.addEventListener('pointerup', endDrag)
  window.addEventListener('pointercancel', endDrag)
}

function onDragMove(event: PointerEvent): void {
  const state = dragging.value
  if (!state) return
  const location = locations.value.find((row) => row.key === state.key)
  if (!location) return
  const point = pointOf(event)
  const dx = point.x - state.fromX
  const dy = point.y - state.fromY

  if (state.mode === 'move') {
    location.x = clamp(snapToGrid(state.origin.x + dx), 0, LAYOUT.width - location.w)
    location.y = clamp(snapToGrid(state.origin.y + dy), 0, LAYOUT.height - location.h)
    return
  }

  location.w = clamp(snapToGrid(state.origin.w + dx), LAYOUT.minW, LAYOUT.width - location.x)
  location.h = clamp(snapToGrid(state.origin.h + dy), LAYOUT.minH, LAYOUT.height - location.y)
}

function endDrag(): void {
  dragging.value = null
  window.removeEventListener('pointermove', onDragMove)
  window.removeEventListener('pointerup', endDrag)
  window.removeEventListener('pointercancel', endDrag)
}

onBeforeUnmount(endDrag)

function arrange(): void {
  const next = autoArrange(definition.value.locations)
  definition.value.locations = next
}

function addLocation(): void {
  const created = newLocation(definition.value.locations)
  definition.value.locations.push(created)
  selectedKey.value = created.key
}

function addPreset(preset: typeof LOCATION_PRESETS[number]): void {
  const created = newPresetLocation(definition.value.locations, preset)
  definition.value.locations.push(created)
  selectedKey.value = created.key
  showPresets.value = false
}

function removeSelected(): void {
  const location = selected.value
  if (!location) return
  const index = definition.value.locations.indexOf(location)
  if (index < 0) return
  definition.value.locations.splice(index, 1)
  selectedKey.value = definition.value.locations[0]?.key ?? null
}

function openShop(): void {
  const location = selected.value
  if (!location) return
  definition.value.businesses.push(newBusiness(definition.value.businesses, location.key))
}

function closeShop(): void {
  const shop = selectedShop.value
  if (!shop) return
  definition.value.businesses = definition.value.businesses.filter((row) => row !== shop)
}

function toggleWeekday(job: WorldDefinitionJob, day: number): void {
  job.weekdays = job.weekdays.includes(day)
    ? job.weekdays.filter((row) => row !== day)
    : [...job.weekdays, day].sort((a, b) => a - b)
}

function staffOptions(business: WorldDefinitionBusiness): Array<{ value: string; label: string }> {
  return business.staff.map((row) => ({ value: row.key, label: row.name || row.key }))
}
</script>

<template>
  <div class="grid min-h-0 gap-2 lg:grid-cols-[minmax(0,1fr)_336px] lg:grid-rows-[minmax(0,1fr)]">
    <!-- 左：平面图 -->
    <section class="animate-rise-in flex min-h-0 flex-col gap-2">
      <div class="flex flex-wrap items-center gap-2">
        <p class="text-[13px] font-medium text-text-strong">城市平面</p>
        <p class="min-w-0 flex-1 truncate text-[11px] text-muted">拖动方块摆位置，右下角拉大小，点一下编辑</p>
        <button
          type="button"
          class="press flex shrink-0 items-center gap-1 rounded-md bg-surface-3 px-2 py-1 text-[12px] text-text transition-colors hover:bg-raised disabled:opacity-40"
          :disabled="disabled || definition.locations.length < 2"
          title="按网格重排，把压在一起的方块分开"
          @click="arrange"
        >
          <Icon name="refresh" :size="12" />
          整理
        </button>
        <button
          type="button"
          class="press flex shrink-0 items-center gap-1 rounded-md bg-surface-3 px-2 py-1 text-[12px] text-text transition-colors hover:bg-raised disabled:opacity-40"
          :disabled="disabled || definition.locations.length >= 12"
          @click="addLocation"
        >
          <Icon name="plus" :size="12" />
          自定义地点
        </button>
        <button type="button" class="press shrink-0 rounded-md bg-surface-3 px-2 py-1 text-[12px] text-text hover:bg-raised disabled:opacity-40" :disabled="disabled || definition.locations.length >= 12" :aria-expanded="showPresets" @click="showPresets = !showPresets">地点预设</button>
      </div>

      <div v-if="showPresets" class="rounded-xl bg-surface-2 p-3">
        <p class="text-[11px] text-muted">选择地点预设；店铺可在添加后另行开设。</p>
        <div class="mt-2 flex flex-wrap gap-2">
          <button v-for="preset in LOCATION_PRESETS" :key="preset.key" type="button" class="press rounded-md bg-raised px-2 py-1 text-[12px] text-text hover:bg-surface-3" :disabled="disabled" @click="addPreset(preset)">{{ preset.name }}</button>
        </div>
      </div>
      <div
        ref="canvasRef"
        class="relative mx-auto w-full max-w-[720px] touch-none overflow-hidden rounded-xl border border-line bg-surface-2 select-none"
        :style="{ aspectRatio: `${LAYOUT.width} / ${LAYOUT.height}` }"
        @pointerdown="selectedKey = null"
      >
        <!-- 网格：给拖动一个尺度感 -->
        <div
          class="pointer-events-none absolute inset-0 opacity-[0.16]"
          :style="{
            backgroundImage:
              'linear-gradient(to right, var(--color-line) 1px, transparent 1px), linear-gradient(to bottom, var(--color-line) 1px, transparent 1px)',
            backgroundSize: `${(100 / LAYOUT.width) * 100}% ${(100 / LAYOUT.height) * 100}%`,
          }"
        />

        <button
          v-for="(location, index) in locations"
          :key="location.id ?? location.key"
          type="button"
          class="stagger-rise group absolute flex flex-col items-start gap-0.5 overflow-hidden rounded-lg border p-1.5 text-left transition-[box-shadow,background-color]"
          :class="tileClass(location)"
          :style="{ ...boxStyle(location), '--i': index }"
          @pointerdown="startDrag($event, location, 'move')"
          @click="selectedKey = location.key"
          @keydown="moveByKey($event, location)"
          :aria-label="`${location.name || location.key}，方向键移动`"
        >
          <span class="w-full truncate text-[12px] font-medium">{{ location.name || location.key }}</span>
          <span class="w-full truncate text-[10px] text-muted">{{ KIND_LABEL[location.kind] }}</span>
          <span
            v-if="definition.businesses.some((row) => row.locationKey === location.key)"
            class="mt-auto flex items-center gap-0.5 text-[10px] text-accent"
          >
            <Icon name="globe" :size="10" />
            有店
          </span>

          <!-- 右下角拉大小 -->
          <span
            class="absolute right-0 bottom-0 h-8 w-8 cursor-nwse-resize rounded-tl bg-accent/70 opacity-0 transition-opacity group-hover:opacity-100"
            :class="selectedKey === location.key ? 'opacity-100' : ''"
            @pointerdown.stop="startDrag($event, location, 'resize')"
          />
        </button>

        <p
          v-if="locations.length === 0"
          class="absolute inset-0 grid place-items-center text-[12px] text-muted"
        >
          还没有地点，点右上角添加地点
        </p>
      </div>

      <p v-if="issues.length > 0" class="rounded-lg bg-danger/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-danger">
        {{ issues[0] }}{{ issues.length > 1 ? `（还有 ${issues.length - 1} 条）` : '' }}
      </p>
    </section>

    <!-- 右：选中那栋楼的资料 -->
    <aside class="scroll-area flex min-h-0 min-w-0 flex-col gap-2 overflow-x-hidden lg:overflow-y-auto">
      <!-- 城本身 -->
      <section class="animate-rise-in rounded-xl bg-surface-2 px-3 py-2">
        <p class="text-[13px] font-medium text-text-strong">这座城</p>
        <div class="mt-2 grid grid-cols-2 gap-2">
          <Field label="名字" class="col-span-2">
            <TextInput v-model="definition.name" size="sm" :disabled="disabled" />
          </Field>
          <Field label="货币">
            <TextInput v-model="definition.currency" size="sm" :disabled="disabled" />
          </Field>
          <Field label="初始余额">
            <NumberInput v-model="definition.startingBalance" :min="0" :max="100000" size="sm" :disabled="disabled" />
          </Field>
          <Field label="时区" class="col-span-2">
            <TextInput v-model="definition.tz" size="sm" mono :disabled="disabled" />
          </Field>
        </div>
      </section>

      <p v-if="!selected" class="rounded-xl bg-surface-2 px-3 py-6 text-center text-[12px] leading-relaxed text-muted">
        点左边任意一个方块<br />就能改它的名字、类型和里面的店
      </p>

      <template v-else>
        <section class="animate-rise-in rounded-xl bg-surface-2 px-3 py-2">
          <div class="flex items-baseline justify-between gap-2">
            <p class="text-[13px] font-medium text-text-strong">地点</p>
            <button
              type="button"
              class="press rounded-md p-1 text-muted transition-colors hover:bg-danger/10 hover:text-danger disabled:opacity-40"
              :disabled="disabled || definition.locations.length <= 2"
              title="删除这个地点"
              @click="removeSelected"
            >
              <Icon name="trash" :size="13" />
            </button>
          </div>
          <div class="mt-1.5 flex flex-col gap-1.5">
            <Field label="名字">
              <TextInput v-model="selected.name" size="sm" :disabled="disabled" />
            </Field>
            <div class="grid grid-cols-2 gap-2">
              <Field label="类型">
                <Select v-model="selected.kind" :options="locationKindOptions" size="sm" :disabled="disabled" />
              </Field>
              <Field label="尺寸">
                <div class="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1">
                  <NumberInput class="min-w-0" v-model="selected.w" :min="LAYOUT.minW" :max="LAYOUT.width" :step="10" size="sm" :disabled="disabled" />
                  <span class="text-[11px] text-muted">×</span>
                  <NumberInput class="min-w-0" v-model="selected.h" :min="LAYOUT.minH" :max="LAYOUT.height" :step="10" size="sm" :disabled="disabled" />
                </div>
              </Field>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <Field label="横坐标"><NumberInput v-model="selected.x" :min="0" :max="LAYOUT.width - selected.w" :step="10" size="sm" :disabled="disabled" aria-label="横坐标" /></Field>
              <Field label="纵坐标"><NumberInput v-model="selected.y" :min="0" :max="LAYOUT.height - selected.h" :step="10" size="sm" :disabled="disabled" aria-label="纵坐标" /></Field>
            </div>
            <Field label="描述">
              <TextInput v-model="selected.description" size="sm" placeholder="一句话" :disabled="disabled" />
            </Field>
          </div>
        </section>

        <!-- 这栋楼上有没有店 -->
        <section v-if="!selectedShop" class="animate-rise-in rounded-xl bg-surface-2 px-3 py-2">
          <p class="text-[13px] font-medium text-text-strong">这里没有店</p>
          <template v-if="selected.kind === 'business'">
            <Field label="挂牌条件">
              <Select :model-value="selected.propertyTerms?.mode ?? 'off'" :options="propertyModeOptions" :disabled="disabled" size="sm" aria-label="挂牌条件" @update:model-value="value => setPropertyMode(String(value ?? 'off'))" />
            </Field>
            <template v-if="selected.propertyTerms">
              <Field label="金额"><NumberInput v-model="selected.propertyTerms.amount" :min="1" :max="100000" size="sm" :disabled="disabled" /></Field>
              <Field v-if="selected.propertyTerms.mode === 'rent'" label="租期">
                <Select :model-value="selected.propertyTerms.period ?? 'monthly'" :options="propertyPeriodOptions" :disabled="disabled" size="sm" aria-label="租期" @update:model-value="setPropertyPeriod" />
              </Field>
              <p class="mt-1 text-[11px] text-muted">挂牌不会扣款。保存后，可在世界地图确认租买，再由经营角色提出店铺方案。</p>
            </template>
            <p v-else class="mt-1 text-[11px] leading-relaxed text-muted">开店后可以定商品价、店员和招聘岗位</p>
            <button
              type="button"
              class="press mt-2 flex w-full items-center justify-center gap-1 rounded-lg bg-surface-3 px-2 py-1.5 text-[12px] text-text transition-colors hover:bg-accent hover:text-accent-text disabled:opacity-40"
              :disabled="disabled || !!selected.propertyTerms || definition.businesses.length >= 8"
              @click="openShop"
            >
              <Icon name="plus" :size="12" />
              在这里开店
            </button>
          </template>
          <p v-else class="mt-1 text-[11px] leading-relaxed text-muted">
            这类地点不能开店。把类型改成「店铺所在地」就会多一个开店按钮。
          </p>
        </section>

        <template v-else>
          <section class="animate-rise-in rounded-xl bg-surface-2 px-3 py-2">
            <div class="flex items-baseline justify-between gap-2">
              <p class="text-[13px] font-medium text-text-strong">店铺</p>
              <button
                type="button"
                class="press rounded-md p-1 text-muted transition-colors hover:bg-danger/10 hover:text-danger disabled:opacity-40"
                :disabled="disabled || definition.businesses.length <= 1"
                title="删掉这家店"
                @click="closeShop"
              >
                <Icon name="trash" :size="13" />
              </button>
            </div>
            <div class="mt-1.5 flex flex-col gap-1.5">
              <Field label="店名">
                <TextInput v-model="selectedShop.name" size="sm" :disabled="disabled" />
              </Field>
              <Field label="类型">
                <Select v-model="selectedShop.kind" :options="businessKindOptions" size="sm" :disabled="disabled" />
              </Field>
              <div class="grid grid-cols-2 gap-2">
                <Field label="开门">
                  <TextInput
                    :model-value="minuteToTime(selectedShop.openMinute)"
                    type="time"
                    size="sm"
                    :disabled="disabled"
                    @update:model-value="(value: string) => (selectedShop!.openMinute = timeToMinute(value))"
                  />
                </Field>
                <Field label="关门">
                  <TextInput
                    :model-value="minuteToTime(selectedShop.closeMinute)"
                    type="time"
                    size="sm"
                    :disabled="disabled"
                    @update:model-value="(value: string) => (selectedShop!.closeMinute = timeToMinute(value))"
                  />
                </Field>
              </div>
              <Textarea v-model="selectedShop.description" :rows="2" placeholder="一句话描述" :disabled="disabled" />
            </div>
          </section>

          <!-- 商品 -->
          <section class="animate-rise-in rounded-xl bg-surface-2 px-3 py-2">
            <div class="flex items-baseline justify-between">
              <p class="text-[13px] font-medium text-text-strong">商品</p>
              <button
                type="button"
                class="press text-[12px] text-accent disabled:opacity-40"
                :disabled="disabled || selectedShop.products.length >= 12"
                @click="selectedShop.products.push(newProduct(selectedShop.products))"
              >
                + 加一件
              </button>
            </div>
            <div class="mt-2 flex flex-col gap-1.5">
              <div v-for="product in selectedShop.products" :key="product.id ?? product.key" class="rounded-lg bg-raised px-2 py-1.5">
                <div class="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5">
                  <TextInput v-model="product.name" size="sm" :disabled="disabled" />
                  <button
                    type="button"
                    class="shrink-0 rounded-md p-1 text-muted transition-colors hover:bg-danger/10 hover:text-danger"
                    :disabled="disabled"
                    title="删掉这件商品"
                    @click="selectedShop.products = selectedShop.products.filter((row) => row !== product)"
                  >
                    <Icon name="trash" :size="12" />
                  </button>
                </div>
                <div class="mt-1 flex min-w-0 flex-wrap items-center gap-1.5">
                  <Select v-model="product.kind" :options="productKindOptions" size="sm" :disabled="disabled" class="w-[86px] shrink-0" />
                  <NumberInput class="min-w-0 flex-1 basis-20" v-model="product.price" :min="1" :max="999" size="sm" :disabled="disabled" suffix="价" />
                  <button
                    type="button"
                    class="press shrink-0 rounded-md px-1.5 py-0.5 text-[10px] transition-colors"
                    :class="product.stock === null ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-3'"
                    :disabled="disabled"
                    @click="product.stock = product.stock === null ? 20 : null"
                  >
                    {{ product.stock === null ? '不限量' : `剩 ${product.stock}` }}
                  </button>
                </div>
              </div>
              <p v-if="selectedShop.products.length === 0" class="text-[11px] text-muted">至少要有一件商品</p>
            </div>
          </section>

          <!-- 店员 -->
          <section class="animate-rise-in rounded-xl bg-surface-2 px-3 py-2">
            <div class="flex items-baseline justify-between">
              <p class="text-[13px] font-medium text-text-strong">店员</p>
              <button
                type="button"
                class="press text-[12px] text-accent disabled:opacity-40"
                :disabled="disabled || selectedShop.staff.length >= 6"
                @click="selectedShop.staff.push(newStaff(selectedShop.staff))"
              >
                + 加人
              </button>
            </div>
            <div class="mt-2 flex flex-col gap-1.5">
              <div v-for="staff in selectedShop.staff" :key="staff.id ?? staff.key" class="rounded-lg bg-raised px-2 py-1.5">
                <div class="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-1.5">
                  <TextInput v-model="staff.name" size="sm" placeholder="名字" :disabled="disabled" />
                  <TextInput v-model="staff.title" size="sm" placeholder="身份" :disabled="disabled" />
                  <button
                    type="button"
                    class="shrink-0 rounded-md p-1 text-muted transition-colors hover:bg-danger/10 hover:text-danger"
                    :disabled="disabled"
                    title="删掉这名店员"
                    @click="selectedShop.staff = selectedShop.staff.filter((row) => row !== staff)"
                  >
                    <Icon name="trash" :size="12" />
                  </button>
                </div>
                <div class="mt-1 grid min-w-0 grid-cols-2 items-center gap-1.5">
                  <TextInput v-model="staff.speechStyle" size="sm" placeholder="说话风格" :disabled="disabled" />
                  <TextInput v-model="staff.bio" size="sm" placeholder="一句话人设" :disabled="disabled" />
                </div>
              </div>
              <p v-if="selectedShop.staff.length === 0" class="text-[11px] text-muted">没人看店，只卖货不出声</p>
            </div>
          </section>

          <!-- 岗位 -->
          <section class="animate-rise-in rounded-xl bg-surface-2 px-3 py-2">
            <div class="flex items-baseline justify-between">
              <p class="text-[13px] font-medium text-text-strong">招聘岗位</p>
              <button
                type="button"
                class="press text-[12px] text-accent disabled:opacity-40"
                :disabled="disabled || selectedShop.jobs.length >= 6"
                @click="selectedShop.jobs.push(newJob(selectedShop.jobs))"
              >
                + 加岗位
              </button>
            </div>
            <div class="mt-2 flex flex-col gap-1.5">
              <div v-for="job in selectedShop.jobs" :key="job.id ?? job.key" class="rounded-lg bg-raised px-2 py-1.5">
                <div class="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,6rem)_auto] items-center gap-1.5">
                  <TextInput v-model="job.title" size="sm" placeholder="岗位名" :disabled="disabled" />
                  <NumberInput class="min-w-0" v-model="job.hourlyWage" :min="1" :max="999" size="sm" suffix="时薪" :disabled="disabled" />
                  <button
                    type="button"
                    class="shrink-0 rounded-md p-1 text-muted transition-colors hover:bg-danger/10 hover:text-danger"
                    :disabled="disabled"
                    title="删掉这个岗位"
                    @click="selectedShop.jobs = selectedShop.jobs.filter((row) => row !== job)"
                  >
                    <Icon name="trash" :size="12" />
                  </button>
                </div>
                <div class="mt-1 grid min-w-0 grid-cols-2 items-center gap-1" data-world-job-hours>
                  <TextInput
                    aria-label="上班时间"
                    :model-value="minuteToTime(job.startMinute)"
                    type="time"
                    size="sm"
                    :disabled="disabled"
                    @update:model-value="(value: string) => (job.startMinute = timeToMinute(value))"
                  />
                  <TextInput
                    aria-label="下班时间"
                    :model-value="minuteToTime(job.endMinute)"
                    type="time"
                    size="sm"
                    :disabled="disabled"
                    @update:model-value="(value: string) => (job.endMinute = timeToMinute(value))"
                  />
                </div>
                <div class="mt-1 flex min-w-0 items-center gap-2" data-world-job-capacity>
                  <span class="shrink-0 text-xs text-muted">人数</span>
                  <NumberInput class="min-w-0 w-20 max-w-full" v-model="job.openings" :min="1" :max="9" size="sm" :disabled="disabled" />
                </div>
                <div class="mt-1 flex flex-wrap items-center gap-1">
                  <button
                    v-for="(label, day) in WEEKDAYS"
                    :key="day"
                    type="button"
                    class="press h-5 w-5 rounded text-[10px] transition-colors"
                    :class="job.weekdays.includes(day) ? 'bg-accent text-accent-text' : 'bg-surface-3 text-muted hover:text-text'"
                    :disabled="disabled"
                    @click="toggleWeekday(job, day)"
                  >
                    {{ label }}
                  </button>
                  <Select
                    v-if="staffOptions(selectedShop).length > 0"
                    :model-value="job.staffKey ?? null"
                    :options="staffOptions(selectedShop)"
                    size="sm"
                    placeholder="谁站这岗"
                    class="ml-auto w-[104px] shrink-0"
                    :disabled="disabled"
                    @update:model-value="(value) => (job.staffKey = value ? String(value) : undefined)"
                  />
                </div>
              </div>
              <p v-if="selectedShop.jobs.length === 0" class="text-[11px] text-muted">不招人也行，只是没人排班</p>
            </div>
          </section>
        </template>
      </template>
    </aside>
  </div>
</template>
