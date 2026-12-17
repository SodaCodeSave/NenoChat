<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { PublicUser } from '@nenochat/shared'
import Avatar from '@/components/ui/Avatar.vue'
import Icon from '@/components/ui/Icon.vue'
import Button from '@/components/ui/form/Button.vue'
import Dialog from '@/components/ui/form/Dialog.vue'
import { userApi } from '@/api/endpoints'
import type { MemberWithUser } from '@/stores/members'
import { useAuthStore } from '@/stores/auth'
import { copyToClipboard } from '@/api/error-display'

const props = defineProps<{
  /** 要展示的群成员；null 时面板关闭 */
  member: MemberWithUser | null
}>()

const emit = defineEmits<{
  (e: 'mention', userId: string, name: string): void
  (e: 'direct', userId: string): void
}>()

const open = defineModel<boolean>('open', { default: false })

const auth = useAuthStore()
/** 成员表里的资料可能不全（本地镜像里没有 user 行），缺了就地补拉一次 */
const fetched = ref<PublicUser | null>(null)
const loading = ref(false)

watch(
  () => props.member?.userId,
  async (userId) => {
    fetched.value = null
    if (!userId || props.member?.user) return
    loading.value = true
    try {
      const result = await userApi.get(userId)
      fetched.value = result.user
    } catch {
      /* 拉不到就只显示昵称与 ID，不阻断面板 */
    } finally {
      loading.value = false
    }
  },
  { immediate: true },
)

const user = computed<PublicUser | null>(() => props.member?.user ?? fetched.value)
const isSelf = computed(() => Boolean(props.member && props.member.userId === auth.user?.id))

/** 备注优先，与消息列表里的显示名保持一致 */
const name = computed(() => {
  if (!props.member) return ''
  return props.member.nickname || user.value?.displayName || user.value?.username || '成员'
})

/** AI 影子账号的 username 是内部 id，不外露 */
const handle = computed(() => {
  const username = user.value?.username ?? ''
  if (!username || username.startsWith('ai_')) return ''
  return `@${username}`
})

const roleLabel = computed(() => {
  switch (props.member?.role) {
    case 'owner':
      return '群主'
    case 'admin':
      return '管理员'
    default:
      return ''
  }
})

function mention(): void {
  if (!props.member) return
  emit('mention', props.member.userId, name.value)
  open.value = false
}

function direct(): void {
  if (!props.member) return
  emit('direct', props.member.userId)
  open.value = false
}

function copyId(): void {
  if (!props.member) return
  void copyToClipboard(props.member.userId)
}
</script>

<template>
  <Dialog v-model:open="open" title="成员资料" width="sm">
    <div v-if="member" class="animate-rise-in space-y-3">
      <div class="flex items-center gap-3">
        <Avatar
          :name="name"
          :src="user?.avatarUrl ?? null"
          :seed="member.userId"
          :size="52"
          ring
        />
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5">
            <p class="truncate text-[15px] font-semibold text-text-strong">{{ name }}</p>
            <span
              v-if="roleLabel"
              class="shrink-0 rounded bg-surface-3 px-1.5 py-0.5 text-[10px] text-muted"
            >
              {{ roleLabel }}
            </span>
          </div>
          <p v-if="handle" class="truncate text-[12px] text-muted">{{ handle }}</p>
        </div>
      </div>

      <p v-if="loading" class="text-[12px] text-muted">正在读取资料…</p>
      <p v-else-if="user?.bio" class="text-[13px] leading-relaxed text-text">{{ user.bio }}</p>

      <div class="flex flex-wrap gap-2 pt-1">
        <Button v-if="!isSelf" size="sm" icon="at" variant="primary" @click="mention">提及</Button>
        <Button v-if="!isSelf" size="sm" icon="message" @click="direct">发私聊</Button>
        <Button size="sm" icon="copy" variant="ghost" @click="copyId">复制 ID</Button>
      </div>
    </div>
  </Dialog>
</template>
