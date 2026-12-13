<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import Dialog from '@/components/ui/form/Dialog.vue'
import Button from '@/components/ui/form/Button.vue'

/** 删除世界的手输确认：名字对上才开放删除按钮 */
const props = withDefaults(defineProps<{ worldName: string; loading?: boolean }>(), { loading: false })
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ (e: 'confirm'): void }>()

const typed = ref('')
const matches = computed(() => typed.value.trim() === props.worldName.trim())

watch(open, (value) => {
  if (value) typed.value = ''
})
</script>

<template>
  <Dialog
    v-model:open="open"
    title="删除这个世界？"
    description="地点、人物、钱包、账本与排班会一起删除，接入这个世界的会话会自动解绑。此操作不可撤销。"
    width="sm"
    :dismissible="!loading"
  >
    <label class="block">
      <span class="text-[12px] text-text">
        请输入世界名 <strong class="font-semibold text-text-strong">{{ worldName }}</strong> 以确认
      </span>
      <input
        v-model="typed"
        type="text"
        :placeholder="worldName"
        autocomplete="off"
        spellcheck="false"
        class="field-shell mt-2 w-full rounded-lg px-2.5 py-2 text-[13px] text-text outline-none placeholder:text-muted/60"
      />
    </label>
    <template #footer>
      <Button icon="close" variant="ghost" :disabled="loading" @click="open = false">取消</Button>
      <Button icon="trash" variant="danger" :loading="loading" :disabled="!matches" @click="emit('confirm')">
        删除世界
      </Button>
    </template>
  </Dialog>
</template>
