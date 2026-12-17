<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  ComboboxAnchor,
  ComboboxContent,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxLabel,
  ComboboxPortal,
  ComboboxRoot,
  ComboboxTrigger,
  ComboboxViewport,
} from 'reka-ui'
import type { AiProvider } from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import SvgIcon from '@/components/ui/SvgIcon.vue'
import { matchModelIcon, matchProviderIcon } from '@/config/ai-providers'

/** reka 的选择项不接受空字符串，用哨兵表示「不设置」 */
const NONE_VALUE = '__none__'

interface ModelOption {
  value: string
  providerId: string
  providerName: string
  model: string
  icon: string | null
}

interface ModelGroup {
  id: string
  label: string
  icon: string | null
  options: ModelOption[]
}

const props = withDefaults(
  defineProps<{
    modelValue: string
    providerId: string
    providers: AiProvider[]
    modelsByProvider: Record<string, string[]>
    placeholder?: string
    id?: string
    size?: 'sm' | 'md'
    disabled?: boolean
    allowNone?: boolean
    noneLabel?: string
  }>(),
  {
    placeholder: '搜索或选择模型',
    size: 'md',
    disabled: false,
    allowNone: false,
    noneLabel: '不设置',
  },
)

const emit = defineEmits<{
  select: [value: { providerId: string; model: string }]
}>()

const search = ref(props.modelValue)
/** 记住最近选中的模型名，关闭下拉时回显，避免等外部 props 异步更新 */
const lastSelected = ref(props.modelValue)
const isOpen = ref(false)

watch(
  () => props.modelValue,
  (value) => {
    lastSelected.value = value
    if (!isOpen.value) search.value = value
  },
  { flush: 'sync' },
)

/** 选项值用 JSON 编码，服务商和模型名里带分隔符也不会串 */
function optionValue(providerId: string, model: string): string {
  return JSON.stringify([providerId, model])
}

function parseValue(value: unknown): { providerId: string; model: string } | null {
  if (typeof value !== 'string' || value === NONE_VALUE) return null
  try {
    const parsed: unknown = JSON.parse(value)
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string'
    ) {
      return { providerId: parsed[0], model: parsed[1] }
    }
  } catch {
    /* 外来的值直接当没有选中 */
  }
  return null
}

/** 单个服务商可选模型：启用列表优先，没配置时回退到拉取到的全量 */
function selectableModels(provider: AiProvider): string[] {
  const list = provider.models ?? []
  if (list.length > 0) return list.filter((m) => m.enabled).map((m) => m.model)
  return props.modelsByProvider[provider.id] ?? []
}

/** 每个服务商一组，同名模型在多家分别列出 */
const groups = computed<ModelGroup[]>(() =>
  props.providers.map((provider) => {
    const icon = matchProviderIcon(provider.name, provider.baseUrl) ?? null
    return {
      id: provider.id,
      label: provider.name,
      icon,
      options: selectableModels(provider).map((model) => ({
        value: optionValue(provider.id, model),
        providerId: provider.id,
        providerName: provider.name,
        model,
        icon: matchModelIcon(model),
      })),
    }
  }),
)

/** 搜索同时匹配模型名和服务商名，空分组直接丢掉 */
const filteredGroups = computed(() => {
  const keyword = search.value.trim().toLowerCase()
  if (!keyword) return groups.value.filter((group) => group.options.length > 0)
  return groups.value
    .map((group) => ({
      ...group,
      options: group.options.filter(
        (option) =>
          option.model.toLowerCase().includes(keyword) ||
          option.providerName.toLowerCase().includes(keyword),
      ),
    }))
    .filter((group) => group.options.length > 0)
})

const showNone = computed(() => {
  if (!props.allowNone) return false
  const keyword = search.value.trim().toLowerCase()
  return !keyword || props.noneLabel.toLowerCase().includes(keyword)
})

/** 当前选中项；同一个模型在多家都有时靠 providerId 区分 */
const selectedValue = computed(() =>
  props.modelValue ? optionValue(props.providerId, props.modelValue) : props.allowNone ? NONE_VALUE : '',
)

const selectedIcon = computed(() => {
  const family = matchModelIcon(props.modelValue)
  if (family) return family
  const provider = props.providers.find((p) => p.id === props.providerId)
  return provider ? (matchProviderIcon(provider.name, provider.baseUrl) ?? null) : null
})

/** 打开时清掉回显词，让全部模型都能直接搜；关闭时恢复回显 */
function onOpenChange(open: boolean): void {
  isOpen.value = open
  if (open) {
    if (search.value === lastSelected.value) search.value = ''
  } else {
    search.value = lastSelected.value
  }
}

function onSelect(value: unknown): void {
  if (value === NONE_VALUE) {
    lastSelected.value = ''
    search.value = ''
    emit('select', { providerId: '', model: '' })
    return
  }
  const parsed = parseValue(value)
  if (parsed) {
    lastSelected.value = parsed.model
    search.value = parsed.model
    emit('select', parsed)
  }
}
</script>

<template>
  <ComboboxRoot
    :model-value="selectedValue"
    :disabled="disabled"
    ignore-filter
    :reset-search-term-on-select="false"
    :reset-search-term-on-blur="false"
    @update:model-value="onSelect"
    @update:open="onOpenChange"
  >
    <ComboboxAnchor
      :id="id"
      class="field-shell flex w-full items-center gap-2 rounded-lg px-2.5 text-left text-text outline-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-55"
      :class="size === 'sm' ? 'h-8 text-[12px]' : 'h-9 text-[13px]'"
    >
      <span
        class="grid shrink-0 place-items-center"
        :class="size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4'"
      >
        <SvgIcon v-if="selectedIcon" :source="selectedIcon" class="h-full w-full" />
        <Icon v-else name="sparkles" :size="size === 'sm' ? 12 : 14" />
      </span>
      <ComboboxInput
        :model-value="search"
        :placeholder="placeholder"
        class="min-w-0 flex-1 bg-transparent text-inherit outline-none placeholder:text-muted/60"
        @update:model-value="search = $event"
      />
      <ComboboxTrigger class="shrink-0 text-muted">
        <Icon name="chevronDown" :size="13" />
      </ComboboxTrigger>
    </ComboboxAnchor>

    <ComboboxPortal>
      <ComboboxContent
        position="popper"
        :side-offset="4"
        class="pop-state z-50 max-h-80 min-w-[var(--reka-combobox-trigger-width)] origin-[var(--reka-combobox-content-transform-origin)] overflow-hidden rounded-xl bg-surface p-1 shadow-[var(--shadow-soft)]"
      >
        <ComboboxViewport class="max-h-76 overflow-y-auto">
          <div
            v-if="filteredGroups.length === 0 && !showNone"
            class="px-2.5 py-3 text-center text-[12px] text-muted"
          >
            没有匹配的模型
          </div>

          <ComboboxGroup v-if="showNone">
            <ComboboxItem
              :value="NONE_VALUE"
              :text-value="noneLabel"
              class="relative flex cursor-default select-none items-center rounded-lg py-1.5 pl-2.5 pr-8 text-[13px] text-text outline-none transition-colors data-[highlighted]:bg-surface-2 data-[state=checked]:font-medium data-[state=checked]:text-accent"
            >
              {{ noneLabel }}
              <ComboboxItemIndicator class="absolute right-2 text-accent">
                <Icon name="check" :size="13" :stroke-width="2.2" />
              </ComboboxItemIndicator>
            </ComboboxItem>
          </ComboboxGroup>

          <ComboboxGroup v-for="group in filteredGroups" :key="group.id">
            <ComboboxLabel
              class="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium text-muted"
            >
              <SvgIcon v-if="group.icon" :source="group.icon" class="h-3 w-3" />
              <Icon v-else name="sparkles" :size="11" />
              {{ group.label }}
            </ComboboxLabel>
            <ComboboxItem
              v-for="option in group.options"
              :key="option.value"
              :value="option.value"
              :text-value="option.model"
              class="relative flex cursor-default select-none items-center gap-2 rounded-lg py-1.5 pl-2.5 pr-8 text-[13px] text-text outline-none transition-colors data-[highlighted]:bg-surface-2 data-[state=checked]:font-medium data-[state=checked]:text-accent"
            >
              <span class="grid h-4 w-4 shrink-0 place-items-center">
                <SvgIcon v-if="option.icon" :source="option.icon" class="h-full w-full" />
                <Icon v-else name="sparkles" :size="14" />
              </span>
              <span class="min-w-0 flex-1 truncate">{{ option.model }}</span>
              <ComboboxItemIndicator class="absolute right-2 text-accent">
                <Icon name="check" :size="13" :stroke-width="2.2" />
              </ComboboxItemIndicator>
            </ComboboxItem>
          </ComboboxGroup>
        </ComboboxViewport>
      </ComboboxContent>
    </ComboboxPortal>
  </ComboboxRoot>
</template>
