<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import Dialog from './Dialog.vue'
import Button from './Button.vue'

/** 危险操作的手输确认：输入完整文本后才开放确认按钮 */
const props = withDefaults(
  defineProps<{
    title: string
    description?: string
    confirmText: string
    subjectLabel?: string
    confirmLabel?: string
    loading?: boolean
  }>(),
  {
    description: '',
    subjectLabel: '',
    confirmLabel: '确认删除',
    loading: false,
  },
)

const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ (e: 'confirm'): void }>()

const typed = ref('')
const matches = computed(() => typed.value.trim() === props.confirmText.trim())

watch(open, (value) => {
  if (value) typed.value = ''
})
</script>

<template>
  <Dialog
    v-model:open="open"
    :title="title"
    :description="description"
    width="sm"
    :dismissible="!loading"
  >
    <label class="block">
      <span class="text-[12px] text-text">
        请输入{{ subjectLabel }} <strong class="font-semibold text-text-strong">{{ confirmText }}</strong> 以确认
      </span>
      <input
        v-model="typed"
        type="text"
        :placeholder="confirmText"
        autocomplete="off"
        spellcheck="false"
        class="field-shell mt-2 w-full rounded-lg px-2.5 py-2 text-[13px] text-text outline-none placeholder:text-muted/60"
      />
    </label>
    <slot />
    <template #footer>
      <Button icon="close" variant="ghost" :disabled="loading" @click="open = false">取消</Button>
      <Button
        icon="trash"
        variant="danger"
        :loading="loading"
        :disabled="!matches"
        @click="emit('confirm')"
      >
        {{ confirmLabel }}
      </Button>
    </template>
  </Dialog>
</template>
