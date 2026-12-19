<script setup lang="ts">
import {
  SelectContent,
  SelectGroup,
  SelectIcon,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectLabel,
  SelectPortal,
  SelectRoot,
  SelectTrigger,
  SelectValue,
  SelectViewport,
} from 'reka-ui'
import { computed, useAttrs } from 'vue'
import Avatar from '../Avatar.vue'
import Icon from '../Icon.vue'
import SvgIcon from '../SvgIcon.vue'

export interface SelectOption {
  value: string | number
  label: string
  description?: string
  disabled?: boolean
  /** 选项左侧图标的 SVG 源码；null 表示显示兜底图标 */
  icon?: string | null
  /** 选项左侧头像：设置后优先于 icon 显示，与 AI 选择框一致 */
  avatar?: { src?: string | null; name?: string; seed?: string }
  /** 分组标题：相同标题的选项归到一组，组内渲染 SelectLabel */
  group?: string
}

const props = withDefaults(
  defineProps<{
    options: SelectOption[]
    placeholder?: string
    disabled?: boolean
    size?: 'sm' | 'md'
    id?: string
    align?: 'start' | 'center' | 'end'
    /** 选择框内左侧图标的 SVG 源码；null 表示显示兜底图标 */
    triggerIcon?: string | null
  }>(),
  {
    placeholder: '请选择',
    disabled: false,
    size: 'md',
    align: 'start',
  },
)

defineOptions({ inheritAttrs: false })

const model = defineModel<string | number | null>({ default: null })
const attrs = useAttrs()

/*
 * 自己算选中项的文字，不依赖 reka 的 SelectValue：
 * 它是从「已挂载的 SelectItem」里找 label 的，而选项在 SelectPortal 里，
 * 关闭状态下根本没挂载——于是选择框永远显示占位符「请选择」。
 */
const currentOption = computed(() => {
  if (model.value === null || model.value === undefined) return null
  return props.options.find((option) => String(option.value) === String(model.value)) ?? null
})
const currentLabel = computed<string | null>(() => currentOption.value?.label ?? null)

/** 按 group 把连续同组选项合并；无 group 的选项各自成组且不渲染标题 */
const groupedOptions = computed<Array<{ label: string | null; options: typeof props.options }>>(() => {
  const groups: Array<{ label: string | null; options: typeof props.options }> = []
  for (const option of props.options) {
    const label = option.group ?? null
    const last = groups[groups.length - 1]
    if (last && last.label === label && label !== null) last.options.push(option)
    else groups.push({ label, options: [option] })
  }
  return groups
})
</script>

<template>
  <SelectRoot v-model="model" :disabled="disabled">
    <SelectTrigger
      :aria-label="attrs['aria-label']"
      :aria-labelledby="attrs['aria-labelledby']"
      :id="id"
      class="field-shell group flex w-full items-center gap-2 rounded-lg px-2.5 text-left text-text outline-none disabled:cursor-not-allowed disabled:opacity-55"
      :class="size === 'sm' ? 'h-8 text-[12px]' : 'h-9 text-[13px]'"
    >
      <Avatar
        v-if="currentOption?.avatar"
        :name="currentOption.avatar.name ?? currentLabel ?? ''"
        :src="currentOption.avatar.src ?? null"
        :seed="currentOption.avatar.seed ?? String(currentOption.value)"
        :size="16"
      />
      <span
        v-else-if="triggerIcon !== undefined"
        class="grid shrink-0 place-items-center"
        :class="size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4'"
      >
        <SvgIcon v-if="triggerIcon" :source="triggerIcon" class="h-full w-full" />
        <Icon v-else name="sparkles" :size="size === 'sm' ? 12 : 14" />
      </span>
      <SelectValue
        :placeholder="placeholder"
        class="min-w-0 flex-1 truncate"
        :class="currentLabel === null ? 'text-muted/60' : ''"
        >{{ currentLabel ?? placeholder }}</SelectValue
      >
      <SelectIcon class="shrink-0 text-muted transition-transform duration-200 group-data-[state=open]:rotate-180">
        <Icon name="chevronDown" :size="13" />
      </SelectIcon>
    </SelectTrigger>

    <SelectPortal>
      <SelectContent
        position="popper"
        :side-offset="4"
        :align="align"
        class="pop-state z-50 max-h-72 min-w-[var(--reka-select-trigger-width)] origin-[var(--reka-select-content-transform-origin)] overflow-hidden rounded-xl bg-surface p-1 shadow-[var(--shadow-soft)]"
      >
        <SelectViewport class="max-h-70 overflow-y-auto">
          <SelectGroup v-for="(group, gi) in groupedOptions" :key="gi">
          <SelectLabel
            v-if="group.label"
            class="px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wide text-muted"
          >{{ group.label }}</SelectLabel>
          <SelectItem
            v-for="option in group.options"
            :key="String(option.value)"
            :value="option.value"
            :disabled="option.disabled"
            class="relative flex cursor-default select-none items-center gap-2 rounded-lg py-1.5 pl-2.5 pr-8 text-[13px] text-text outline-none transition-colors data-[highlighted]:bg-surface-2 data-[disabled]:cursor-not-allowed data-[disabled]:opacity-40 data-[state=checked]:font-medium data-[state=checked]:text-accent"
          >
            <Avatar
              v-if="option.avatar"
              :name="option.avatar.name ?? option.label"
              :src="option.avatar.src ?? null"
              :seed="option.avatar.seed ?? String(option.value)"
              :size="16"
            />
            <span
              v-else-if="option.icon !== undefined"
              class="grid shrink-0 place-items-center"
              :class="size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4'"
            >
              <SvgIcon v-if="option.icon" :source="option.icon" class="h-full w-full" />
              <Icon v-else name="sparkles" :size="size === 'sm' ? 12 : 14" />
            </span>
            <span class="min-w-0 flex-1">
              <SelectItemText class="block truncate">{{ option.label }}</SelectItemText>
              <span v-if="option.description" class="block truncate text-[11px] text-muted">
                {{ option.description }}
              </span>
            </span>
            <SelectItemIndicator class="absolute right-2 text-accent">
              <Icon name="check" :size="13" :stroke-width="2.2" />
            </SelectItemIndicator>
          </SelectItem>
        </SelectGroup>
        </SelectViewport>
      </SelectContent>
    </SelectPortal>
  </SelectRoot>
</template>
