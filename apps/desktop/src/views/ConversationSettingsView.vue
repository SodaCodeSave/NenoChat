<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { AiPersona, Conversation, Member, NotificationLevel, PublicUser } from '@nenochat/shared'
import { ChatMode, RELATIONSHIP_STAGE_LABELS } from '@nenochat/shared'
import Avatar from '@/components/ui/Avatar.vue'
import AvatarUploader from '@/components/settings/AvatarUploader.vue'
import Button from '@/components/ui/form/Button.vue'
import ConfirmDialog from '@/components/ui/form/ConfirmDialog.vue'
import Icon from '@/components/ui/Icon.vue'
import { PERSONA_SECTIONS } from '@/components/settings/persona-sections'
import { describeChatModel } from '@/composables/conversation-model'
import MemoryPanel from '@/components/ai/MemoryPanel.vue'
import ConversationAttachments from '@/components/chat/ConversationAttachments.vue'
import SchedulePanel from '@/components/ai/SchedulePanel.vue'
import ConversationSceneSetting from '@/components/ai/ConversationSceneSetting.vue'
import { conversationApi, userApi } from '@/api/endpoints'
import { aiApi } from '@/api/ai'
import { deleteConversationMessages as deleteLocalConversationMessages } from '@/db/dao/messages'
import { hasLocalDb } from '@/platform/db'
import { useAiStore } from '@/stores/ai'
import { useMessagesStore } from '@/stores/messages'
import { useServersStore } from '@/stores/servers'
import { useConversationsStore } from '@/stores/conversations'
import { useMembersStore } from '@/stores/members'
import { useUiStore } from '@/stores/ui'
import { useWorldStore } from '@/stores/world'
import BetaTag from '@/components/world/BetaTag.vue'

interface MemberWithUser extends Member {
  user: PublicUser | null
}

interface Detail {
  conversation: Conversation
  me: Member
  members: MemberWithUser[]
}

const route = useRoute()
const router = useRouter()
const conversations = useConversationsStore()
const members = useMembersStore()
const messages = useMessagesStore()
const servers = useServersStore()
const ai = useAiStore()
const ui = useUiStore()
const world = useWorldStore()

const conversationId = computed(() => String(route.params.conversationId ?? ''))
const detail = ref<Detail | null>(null)
const loading = ref(false)
const saving = ref(false)
const error = ref<unknown>(null)
const notice = ref<string | null>(null)
const attachmentsOpen = ref(false)
watch([conversationId, () => servers.currentId], () => { attachmentsOpen.value = false })

const name = ref('')
const announcement = ref('')
const avatarUrl = ref<string | null>(null)

const addKeyword = ref('')
const addResults = ref<PublicUser[]>([])
const addSelected = ref<Array<{ id: string; name: string; avatarUrl?: string | null; seed: string }>>([])
const adding = ref(false)

const transferOpen = ref(false)
const dissolveArmed = ref(false)
const confirmClearHistory = ref(false)
const confirmClearMemory = ref(false)
const alsoDeleteLocalHistory = ref(false)
const clearingHistory = ref(false)
const clearingMemory = ref(false)

const me = computed(() => detail.value?.me ?? null)
const isOwner = computed(() => me.value?.role === 'owner')
const isAdmin = computed(() => me.value?.role === 'admin')
const canManage = computed(() => isOwner.value || isAdmin.value)
const isGroup = computed(() => detail.value?.conversation.type === 'group')
const isAiConversation = computed(() => detail.value?.conversation.type === 'ai')

/** 会话级免打扰：null 表示跟随设置里的全局默认 */
const notificationLevel = computed<NotificationLevel | null>(
  () => (detail.value?.me.notificationLevel as NotificationLevel | null) ?? null,
)
const notificationOptions: Array<{ key: NotificationLevel | null; label: string; hint: string }> = [
  { key: null, label: '跟随全局', hint: '使用设置里的默认级别' },
  { key: 'all', label: '全部消息', hint: '每条消息都提醒' },
  { key: 'mentions', label: '仅 @ 提及', hint: '只有被 @ 时提醒' },
  { key: 'none', label: '不接收', hint: '静音本会话' },
]

async function setNotificationLevel(value: NotificationLevel | null): Promise<void> {
  if (!me.value) return
  error.value = null
  try {
    const result = await conversationApi.updateMember(conversationId.value, me.value.userId, {
      notificationLevel: value,
    })
    if (detail.value) detail.value.me = result.member
    const target = conversations.byId.get(conversationId.value)
    if (target) target.notificationLevel = value
    notice.value = '已更新通知设置'
  } catch (e) {
    error.value = e instanceof Error ? e : '更新失败'
  }
}

/** 会话标题：群聊是「群设置」，AI 会话是「AI 设置」 */
const pageTitle = computed(() => {
  if (isAiConversation.value) return 'AI 设置'
  if (isGroup.value) return '群设置'
  return '会话设置'
})

/** 会话里只做跳转：角色设定统一在独立的角色设置页里改，改完全局生效 */
const persona = computed<AiPersona | null>(() => ai.personaOf(conversationId.value) ?? null)

const sharedAi = ref<{ enabled: boolean; defaultProviderModel?: string | null } | null>(null)
const checkingSharedAi = ref(false)

// 不等模型接口才渲染设置页，也不为真人或群聊读取 AI 模型；切会话/服务器即作废旧结果。
watch([isAiConversation, conversationId, () => servers.currentId], ([isAi], _, onCleanup) => {
  let stale = false
  onCleanup(() => { stale = true })
  sharedAi.value = null
  checkingSharedAi.value = isAi
  if (!isAi) return
  void aiApi.sharedChatModel().then(({ enabled, defaultProviderModel }) => {
    if (!stale) sharedAi.value = { enabled, defaultProviderModel }
  }).catch(() => undefined).finally(() => {
    if (!stale) checkingSharedAi.value = false
  })
}, { immediate: true })

const currentModel = computed(() => describeChatModel(
  persona.value,
  ai.providerOf(persona.value),
  sharedAi.value,
  checkingSharedAi.value || ai.loading,
))

const currentModelTarget = computed(() => {
  const target = persona.value
  return currentModel.value.source === 'role' && target && !target.isAssistant && ui.roleplayEnabled
    ? {
        name: 'persona-editor',
        params: { personaId: target.id },
        query: { from: '/settings/conversation/' + conversationId.value },
        hash: '#' + PERSONA_SECTIONS.model.id,
      }
    : { name: 'settings', params: { section: 'ai' }, hash: '#providers' }
})

type PanelKey = 'memory' | 'schedule'
/** 记忆与日程共用展开位，桌面折叠区块与手机抽屉互斥 */
const activePanel = ref<PanelKey | null>(null)
const turnMemoryMessageId = computed(() => {
  const messageId = route.query.memoryFor
  return typeof messageId === 'string' && messageId ? messageId : undefined
})
const memorySection = ref<HTMLElement | null>(null)

watch([turnMemoryMessageId, isAiConversation, conversationId], async ([messageId, isAi]) => {
  if (!messageId || !isAi) return
  activePanel.value = 'memory'
  await nextTick()
  memorySection.value?.scrollIntoView?.({ block: 'start' })
}, { flush: 'post' })

function showAllMemories(): void {
  const query = { ...route.query }
  delete query.memoryFor
  void router.replace({ query })
}

function togglePanel(key: PanelKey): void {
  activePanel.value = activePanel.value === key ? null : key
}

function openPersonaSettings(): void {
  const target = persona.value
  if (!target) return
  void router.push({
    name: 'persona-editor',
    params: { personaId: target.id },
    query: { from: `/settings/conversation/${conversationId.value}` },
  })
}

/** 对话模式：只影响这一个会话，角色那边的默认值不动 */
const isRoleplayMode = computed(() => ai.chatModeOf(conversationId.value) === ChatMode.Roleplay)

/** 这条会话接入的 World；为空表示没接，保持纯聊天 */
const worldId = computed(() => world.sessionWorld[conversationId.value] ?? null)
const worldName = computed(() => (worldId.value ? (world.worldOf(worldId.value)?.name ?? '已接入的世界') : ''))

async function attachWorld(): Promise<void> {
  try {
    await world.loadWorlds(true)
    // 没有世界就先建一个：模板城市是唯一入口，不让用户对着空列表发呆
    let target: string | null = world.worlds[0]?.id ?? null
    if (!target) target = await world.createWorld()
    if (!target) {
      error.value = '创建世界失败'
      return
    }
    const ok = await world.bindSession(conversationId.value, target)
    notice.value = ok ? '已接入城市，她会有自己的作息与位置' : '接入失败'
    if (!ok) return
    router.push(`/world/${target}`)
  } catch (e) {
    error.value = e instanceof Error ? e : '接入失败'
  }
}

/** 切换到另一个已存在的世界：同一角色在新世界里有独立的身份与钱包 */
async function switchWorld(target: string): Promise<void> {
  if (target === worldId.value) return
  const ok = await world.bindSession(conversationId.value, target)
  notice.value = ok ? '已换到另一个世界' : '切换失败'
  if (!ok) return
  await world.loadCandidates(target)
  router.push(`/world/${target}`)
}

async function detachWorld(): Promise<void> {
  const ok = await world.unbindSession(conversationId.value)
  notice.value = ok ? '已脱离城市，回到纯聊天' : '操作失败'
}

async function toggleChatMode(): Promise<void> {
  const next = isRoleplayMode.value ? ChatMode.Daily : ChatMode.Roleplay
  try {
    await ai.setChatMode(conversationId.value, next)
    notice.value = next === ChatMode.Roleplay ? '已进入场景扮演' : '已切回日常对话'
  } catch (e) {
    error.value = e instanceof Error ? e : '切换失败'
  }
}

const personaByUserId = computed(() => {
  const map = new Map<string, AiPersona>()
  for (const persona of ai.personas) {
    if (persona.userId) map.set(persona.userId, persona)
  }
  return map
})

const memberUserIds = computed(() => new Set(detail.value?.members.map((m) => m.userId) ?? []))
const addablePersonas = computed(() =>
  ai.personas.filter((persona) => persona.userId && !memberUserIds.value.has(persona.userId)),
)
const transferCandidates = computed(
  () =>
    detail.value?.members.filter(
      (m) => m.userId !== me.value?.userId && !personaByUserId.value.has(m.userId),
    ) ?? [],
)

async function load(): Promise<void> {
  const id = conversationId.value
  if (!id) return
  loading.value = true
  error.value = null
  try {
    const result = await conversationApi.detail(id)
    if (id !== conversationId.value) return
    detail.value = { conversation: result.conversation, me: result.me, members: result.members }
    name.value = result.conversation.name ?? ''
    announcement.value = result.conversation.announcement ?? ''
    avatarUrl.value = result.conversation.avatarUrl ?? null
    await members.load(id, true)
    void ai.load()
  } catch (e) {
    if (id === conversationId.value) error.value = e instanceof Error ? e : '加载群资料失败'
  } finally {
    if (id === conversationId.value) loading.value = false
  }
}

/** 只清当前 AI 会话的服务端记录；勾选时把这台设备的镜像也清掉 */
async function clearConversationHistory(): Promise<void> {
  clearingHistory.value = true
  error.value = null
  notice.value = null
  try {
    await aiApi.deleteConversationMessages(conversationId.value)
    attachmentsOpen.value = false
    const serverId = servers.currentId
    if (alsoDeleteLocalHistory.value && serverId && hasLocalDb()) {
      await deleteLocalConversationMessages(serverId, conversationId.value)
    }
    if (alsoDeleteLocalHistory.value) messages.reset()
    notice.value = alsoDeleteLocalHistory.value
      ? '已删除这个会话的聊天记录与本机记录'
      : '已删除这个会话的聊天记录，AI 也会忘记这段历史'
    confirmClearHistory.value = false
  } catch (e) {
    error.value = e instanceof Error ? e : '删除聊天记录失败'
  } finally {
    clearingHistory.value = false
  }
}

async function clearConversationMemory(): Promise<void> {
  clearingMemory.value = true
  error.value = null
  notice.value = null
  try {
    await aiApi.deleteConversationMemories(conversationId.value)
    notice.value = '已删除这个会话的 AI 记忆，其它会话与角色记忆不受影响'
    confirmClearMemory.value = false
  } catch (e) {
    error.value = e instanceof Error ? e : '删除 AI 记忆失败'
  } finally {
    clearingMemory.value = false
  }
}

onMounted(async () => {
  await load()
  // AI 会话才需要世界：先把已有世界拉出来，方便切换
  if (isAiConversation.value) {
    await world.loadWorlds()
    await world.loadSessionWorld(conversationId.value)
  }
})
watch(conversationId, () => {
  detail.value = null
  activePanel.value = null
  void load()
})

async function saveInfo(): Promise<void> {
  if (saving.value) return
  saving.value = true
  error.value = null
  notice.value = null
  try {
    const result = await conversationApi.update(conversationId.value, {
      name: name.value.trim(),
      announcement: announcement.value.trim() ? announcement.value.trim() : null,
      avatarUrl: avatarUrl.value,
    })
    if (detail.value) detail.value.conversation = result.conversation
    await conversations.refresh()
    notice.value = '已保存'
  } catch (e) {
    error.value = e instanceof Error ? e : '保存失败'
  } finally {
    saving.value = false
  }
}

async function onAvatarUploaded(url: string): Promise<void> {
  avatarUrl.value = url
  await saveInfo()
}

let searchTimer: ReturnType<typeof setTimeout> | null = null
watch(addKeyword, (value) => {
  if (searchTimer) clearTimeout(searchTimer)
  const query = value.trim()
  if (!query) {
    addResults.value = []
    return
  }
  searchTimer = setTimeout(async () => {
    try {
      const found = await userApi.search(query)
      addResults.value = found.users.filter((user) => !memberUserIds.value.has(user.id))
    } catch {
      addResults.value = []
    }
  }, 260)
})

function togglePickable(candidate: { id: string; name: string; avatarUrl?: string | null; seed: string }): void {
  const exists = addSelected.value.some((item) => item.id === candidate.id)
  addSelected.value = exists
    ? addSelected.value.filter((item) => item.id !== candidate.id)
    : [...addSelected.value, candidate]
}

function toggleUser(user: PublicUser): void {
  togglePickable({ id: user.id, name: user.displayName, avatarUrl: user.avatarUrl, seed: user.id })
}

function togglePersona(persona: AiPersona): void {
  if (!persona.userId) return
  togglePickable({ id: persona.userId, name: persona.name, avatarUrl: persona.avatarUrl, seed: persona.id })
}

async function addMembers(): Promise<void> {
  if (addSelected.value.length === 0 || adding.value) return
  adding.value = true
  error.value = null
  try {
    await conversationApi.addMembers(
      conversationId.value,
      addSelected.value.map((item) => item.id),
    )
    addSelected.value = []
    addKeyword.value = ''
    addResults.value = []
    await load()
    await conversations.refresh()
    notice.value = '已添加成员'
  } catch (e) {
    error.value = e instanceof Error ? e : '添加失败'
  } finally {
    adding.value = false
  }
}

async function setRole(member: MemberWithUser, role: 'member' | 'admin'): Promise<void> {
  error.value = null
  try {
    await conversationApi.updateMember(conversationId.value, member.userId, { role })
    await members.load(conversationId.value, true)
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e : '修改失败'
  }
}

async function toggleMute(member: MemberWithUser): Promise<void> {
  error.value = null
  try {
    const muted = member.muteUntil && member.muteUntil > Date.now()
    await conversationApi.updateMember(conversationId.value, member.userId, {
      muteUntil: muted ? null : Date.now() + 60 * 60 * 1000,
    })
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e : '操作失败'
  }
}

async function kick(member: MemberWithUser): Promise<void> {
  error.value = null
  try {
    await conversationApi.removeMember(conversationId.value, member.userId)
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e : '移除失败'
  }
}

async function transferTo(member: MemberWithUser): Promise<void> {
  error.value = null
  transferOpen.value = false
  try {
    await conversationApi.transfer(conversationId.value, member.userId)
    await load()
    notice.value = '已转让群主'
  } catch (e) {
    error.value = e instanceof Error ? e : '转让失败'
  }
}

async function dissolve(): Promise<void> {
  if (!dissolveArmed.value) {
    dissolveArmed.value = true
    return
  }
  error.value = null
  try {
    await conversationApi.dissolve(conversationId.value)
    conversations.remove(conversationId.value)
    void router.replace('/')
  } catch (e) {
    error.value = e instanceof Error ? e : '解散失败'
  }
}

async function leave(): Promise<void> {
  error.value = null
  try {
    await conversationApi.removeMember(conversationId.value, me.value?.userId ?? '')
    conversations.remove(conversationId.value)
    void router.replace('/')
  } catch (e) {
    error.value = e instanceof Error ? e : '退出失败'
  }
}

function displayName(member: MemberWithUser): string {
  return member.nickname || member.user?.displayName || member.userId
}

function jumpToAttachment(messageId: string): void {
  void router.push({ name: 'conversation', params: { conversationId: conversationId.value }, query: { m: messageId } })
}

function backToChat(): void {
  void router.push(`/c/${conversationId.value}`)
}
</script>

<template>
  <div class="flex h-full flex-col">
    <header
      class="flex shrink-0 items-center gap-2 border-b border-line px-3 pb-1"
      :class="
        ui.isMobile
          ? 'min-h-[calc(3rem+var(--safe-top))] pt-[var(--safe-top)]'
          : 'h-14'
      "
      data-tauri-drag-region
    >
      <button
        type="button"
        class="rounded-md p-2 text-muted hover:bg-surface-2 active:bg-surface-3"
        @click="backToChat"
      >
        <Icon name="arrowLeft" :size="19" />
      </button>
      <h1 class="text-[16px] font-semibold text-text-strong">{{ pageTitle }}</h1>
    </header>

    <div class="scroll-area flex-1 px-4 py-4 md:px-5 md:py-5">
      <div class="mx-auto max-w-2xl space-y-4">
        <p v-if="error" class="text-[12px] text-danger"><ErrorText :error="error" /></p>
        <p v-else-if="notice" class="text-[12px] text-accent">{{ notice }}</p>

        <p v-if="loading && !detail" class="py-10 text-center text-[12px] text-muted">加载中…</p>

        <template v-else-if="detail">
          <!-- AI 会话：角色本身在独立页面里编辑，这里只给摘要与入口 -->
          <template v-if="isAiConversation">
            <RouterLink
              :to="currentModelTarget"
              class="enter-rise flex items-center gap-3 rounded-xl bg-surface-2 px-4 py-3 hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <Icon name="cpu" :size="16" class="shrink-0 text-muted" />
              <span class="shrink-0 text-[13px] font-medium text-text">当前模型</span>
              <span class="ml-auto min-w-0 text-right">
                <span class="block truncate text-[13px] text-text" :title="currentModel.label">
                  {{ currentModel.label }}
                </span>
                <span v-if="currentModel.hint" class="block text-[11px] text-muted">{{ currentModel.hint }}</span>
              </span>
              <Icon name="chevronRight" :size="15" class="shrink-0 text-muted" />
            </RouterLink>
            <!-- 角色卡片只在扮演开着时出现：关掉后角色这个概念整体隐去 -->
            <section v-if="ui.roleplayEnabled && !persona" class="enter-rise rounded-xl bg-surface-2 p-6 text-center">
              <p class="text-[13px] text-text">这个会话还没有绑定 AI 角色</p>
            </section>
            <template v-else-if="ui.roleplayEnabled && persona">
              <section class="enter-rise rounded-xl bg-surface-2 p-4">
                <div class="flex items-start gap-3">
                  <Avatar
                    :name="persona.name"
                    :src="persona.avatarUrl"
                    :seed="persona.id"
                    :size="48"
                  />
                  <div class="min-w-0 flex-1">
                    <p class="flex items-center gap-1.5 text-[14px] font-semibold text-text-strong">
                      <span class="truncate">{{ persona.name }}</span>
                      <span
                        v-if="persona.relationship"
                        class="shrink-0 rounded bg-mention/10 px-1 text-[10px] font-normal text-mention"
                      >
                        {{ RELATIONSHIP_STAGE_LABELS[persona.relationship.stage] }}
                      </span>
                    </p>
                    <p class="mt-1 line-clamp-3 text-[12px] leading-relaxed text-muted">
                      {{ persona.description || persona.personality || persona.systemPrompt || '还没有写角色设定' }}
                    </p>
                  </div>
                </div>
                <div class="mt-3 flex items-end justify-between gap-3">
                  <p class="min-w-0 text-[11px] leading-relaxed text-muted">
                    设定、提示词与开场白在独立页面里改，保存后它参与的所有会话都生效。
                  </p>
                  <Button size="sm" icon="edit" @click="openPersonaSettings">角色设置</Button>
                </div>
              </section>
            </template>

            <section v-if="persona && ui.roleplayEnabled" class="enter-rise rounded-xl bg-surface-2 p-4">
              <div class="flex items-start justify-between gap-4">
                <div class="min-w-0">
                  <p class="text-[13px] font-medium text-text-strong">对话模式</p>
                  <p class="mt-1 text-[12px] leading-relaxed text-muted">
                    {{
                      isRoleplayMode
                        ? '按情景与角色演下去，允许动作描写；不注入现实记忆与日程，也不会主动发消息。'
                        : '像和人聊天一样说话，角色的记忆、关系与日程都会参与上下文。'
                    }}
                  </p>
                </div>
                <Button icon="sparkles" size="sm" @click="toggleChatMode">
                  {{ isRoleplayMode ? '切回日常' : '进入扮演' }}
                </Button>
              </div>
            </section>

            <ConversationSceneSetting
              v-if="ui.roleplayEnabled && !persona?.isAssistant && !persona?.isSystem && !(ui.nenoWorldEnabled && worldId)"
              :key="JSON.stringify([servers.currentId, me?.userId, conversationId, isRoleplayMode])"
              :conversation-id="conversationId"
              :needs-roleplay="!isRoleplayMode"
            />

            <!-- NenoWorld 关掉后这一整块都不出现：用户说过不想再看到它 -->
            <section v-if="persona && ui.nenoWorldEnabled" class="enter-rise rounded-xl bg-surface-2 p-4">
              <div class="flex items-start justify-between gap-4">
                <div class="min-w-0">
                  <p class="flex items-center gap-1.5 text-[13px] font-medium text-text-strong">
                    NenoWorld
                    <BetaTag />
                  </p>
                  <p class="mt-1 text-[12px] leading-relaxed text-muted">
                    {{
                      worldId
                        ? `已接入「${worldName}」：她有自己的位置、活动和钱包，地图只用来观察。`
                        : '接入后角色会有真实的位置、工作与钱包，买东西和上班都在聊天里说。'
                    }}
                  </p>
                </div>
                <div class="flex shrink-0 items-center gap-2">
                  <Button icon="compass" v-if="worldId" size="sm" @click="router.push(`/world/${worldId}`)">
                    查看城市
                  </Button>
                  <Button icon="logout" v-if="worldId" size="sm" @click="detachWorld">脱离</Button>
                  <Button icon="plug" v-else size="sm" @click="attachWorld">接入城市</Button>
                </div>
              </div>
              <!-- 有多个世界时才需要这一行：一个 World 一套身份与钱包 -->
              <div v-if="world.worlds.length > 1" class="mt-2 flex flex-wrap gap-1.5">
                <button
                  v-for="item in world.worlds"
                  :key="item.id"
                  type="button"
                  class="rounded-md px-2 py-1 text-[12px] transition-colors"
                  :class="
                    item.id === worldId
                      ? 'bg-accent text-accent-text'
                      : 'bg-surface-3 text-muted hover:bg-surface-3/70'
                  "
                  @click="switchWorld(item.id)"
                >
                  {{ item.name }}
                </button>
              </div>
            </section>

            <template v-if="!ui.isMobile">
              <section v-if="persona || turnMemoryMessageId" ref="memorySection" class="enter-rise overflow-hidden rounded-xl bg-surface-2">
                <button
                  type="button"
                  class="press flex w-full items-center gap-2.5 px-4 py-3 text-left transition-colors hover:bg-surface-3"
                  @click="togglePanel('memory')"
                >
                  <Icon name="memory" :size="16" class="text-mention" />
                  <span class="min-w-0 flex-1 text-[13px] font-medium text-text-strong">AI 记忆</span>
                  <Icon
                    name="chevronDown"
                    :size="15"
                    class="shrink-0 text-muted transition-transform"
                    :class="activePanel === 'memory' ? 'rotate-180' : ''"
                  />
                </button>
                <div v-if="activePanel === 'memory'" class="animate-rise-in border-t border-line px-4 pb-4 pt-3">
                  <MemoryPanel
                    :key="turnMemoryMessageId ?? conversationId"
                    :conversation-id="conversationId"
                    :message-id="turnMemoryMessageId"
                    embedded
                    @show-all="showAllMemories"
                  />
                </div>
              </section>

              <section v-if="persona && ui.roleplayEnabled && !persona.isAssistant" class="enter-rise overflow-hidden rounded-xl bg-surface-2">
                <button
                  type="button"
                  class="press flex w-full items-center gap-2.5 px-4 py-3 text-left transition-colors hover:bg-surface-3"
                  @click="togglePanel('schedule')"
                >
                  <Icon name="calendar" :size="16" class="text-accent" />
                  <span class="min-w-0 flex-1 text-[13px] font-medium text-text-strong">今日日程</span>
                  <Icon
                    name="chevronDown"
                    :size="15"
                    class="shrink-0 text-muted transition-transform"
                    :class="activePanel === 'schedule' ? 'rotate-180' : ''"
                  />
                </button>
                <div v-if="activePanel === 'schedule'" class="animate-rise-in border-t border-line px-4 pb-4 pt-3">
                  <SchedulePanel :conversation-id="conversationId" embedded />
                </div>
              </section>
            </template>

            <section v-else-if="persona" class="enter-rise overflow-hidden rounded-xl bg-surface-2">
              <button
                type="button"
                class="flex w-full items-center gap-2.5 px-4 py-3 text-left active:bg-surface-3"
                @click="togglePanel('memory')"
              >
                <Icon name="memory" :size="16" class="text-mention" />
                <span class="min-w-0 flex-1 text-[13px] font-medium text-text-strong">AI 记忆</span>
                <Icon name="chevronRight" :size="15" class="shrink-0 text-muted" />
              </button>
              <button
                v-if="ui.roleplayEnabled && !persona.isAssistant"
                type="button"
                class="flex w-full items-center gap-2.5 border-t border-line px-4 py-3 text-left active:bg-surface-3"
                @click="togglePanel('schedule')"
              >
                <Icon name="calendar" :size="16" class="text-accent" />
                <span class="min-w-0 flex-1 text-[13px] font-medium text-text-strong">今日日程</span>
                <Icon name="chevronRight" :size="15" class="shrink-0 text-muted" />
              </button>
            </section>

            <!-- 只作用于这个 AI 会话的清理 -->
            <section class="enter-rise rounded-xl bg-surface-2 p-4">
              <p class="text-[13px] font-medium text-text-strong">删除这个会话的数据</p>
              <p class="mt-0.5 mb-3 text-[12px] text-muted">只影响这个 AI 会话，其它会话与角色记忆不受影响</p>
              <div class="flex flex-wrap gap-2">
                <Button
                  variant="danger-ghost"
                  size="sm"
                  icon="trash"
                  :disabled="clearingHistory || clearingMemory"
                  @click="alsoDeleteLocalHistory = false; confirmClearHistory = true"
                >
                  删除聊天记录
                </Button>
                <Button
                  variant="danger-ghost"
                  size="sm"
                  icon="brain"
                  :disabled="clearingHistory || clearingMemory"
                  @click="confirmClearMemory = true"
                >
                  删除 AI 记忆
                </Button>
              </div>

              <ConfirmDialog
                v-model:open="confirmClearHistory"
                title="删除这个会话的聊天记录？"
                description="会删除这个会话在服务端的所有消息，AI 也会忘记这段历史；会话本身会保留，可以继续在这里聊天。此操作不可撤销。"
                confirm-text="确认删除"
                :loading="clearingHistory"
                @confirm="clearConversationHistory"
              >
                <label class="flex cursor-pointer items-center gap-2 rounded-lg bg-surface-3 px-3 py-2 text-[12px] text-text">
                  <input v-model="alsoDeleteLocalHistory" type="checkbox" class="accent-accent" />
                  <span>同时删除本机聊天记录</span>
                </label>
              </ConfirmDialog>

              <ConfirmDialog
                v-model:open="confirmClearMemory"
                title="删除这个会话的 AI 记忆？"
                description="只忘掉从这个会话沉淀的记忆，聊天记录、其它会话与角色记忆都会保留。此操作不可撤销。"
                confirm-text="确认删除"
                :loading="clearingMemory"
                @confirm="clearConversationMemory"
              />
            </section>
          </template>

          <section v-else-if="!isGroup" class="enter-rise rounded-xl bg-surface-2 p-6 text-center">
            <p class="text-[13px] text-text">这里是群设置</p>
            <p class="mt-1 text-[12px] text-muted">私聊资料请到「设置」里修改</p>
          </section>

          <template v-else>
            <!-- 群资料 -->
            <section class="enter-rise rounded-xl bg-surface-2 p-4">
              <div class="flex items-start gap-4">
                <AvatarUploader
                  :src="avatarUrl"
                  :name="name || detail.conversation.name"
                  :size="60"
                  hint="建议方形图片"
                  :disabled="!canManage"
                  @uploaded="onAvatarUploaded"
                />
                <div class="min-w-0 flex-1">
                  <label class="mb-1 block text-[11px] font-medium tracking-wide text-muted">
                    群名称
                  </label>
                  <input
                    v-model="name"
                    type="text"
                    maxlength="64"
                    :disabled="!canManage"
                    class="h-9 w-full rounded-lg border border-line bg-surface-2 px-3 text-[13.5px] outline-none focus:border-accent disabled:opacity-60"
                  />
                </div>
              </div>

              <label class="mt-4 mb-1 block text-[11px] font-medium tracking-wide text-muted">
                群公告
              </label>
              <textarea
                v-model="announcement"
                rows="4"
                maxlength="4000"
                :disabled="!canManage"
                placeholder="拉 AI 进群后，它也会看到群公告"
                class="w-full resize-none rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13px] outline-none focus:border-accent disabled:opacity-60"
              ></textarea>

              <div class="mt-3 flex items-center justify-between">
                <p class="text-[12px] text-muted">
                  {{ detail.members.length }} 位成员 · 群主可管理权限
                </p>
                <button
                  type="button"
                  class="rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-accent-text disabled:opacity-50"
                  :disabled="!canManage || saving"
                  @click="saveInfo"
                >
                  {{ saving ? '保存中…' : '保存' }}
                </button>
              </div>
            </section>

            <!-- 成员 -->
            <section class="enter-rise rounded-xl bg-surface-2 p-4">
              <div class="mb-2 flex items-center justify-between">
                <p class="text-[13px] font-medium text-text-strong">成员</p>
                <p class="text-[12px] text-muted">{{ detail.members.length }} 人</p>
              </div>

              <div
                v-for="member in detail.members"
                :key="member.userId"
                class="mb-1 flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-surface-2"
              >
                <Avatar
                  :name="displayName(member)"
                  :src="member.user?.avatarUrl"
                  :seed="member.userId"
                  :size="34"
                />
                <div class="min-w-0 flex-1">
                  <p class="truncate text-[13px] text-text-strong">
                    {{ displayName(member) }}
                    <span v-if="member.role === 'owner'" class="ml-1 text-[11px] text-accent">群主</span>
                    <span v-else-if="member.role === 'admin'" class="ml-1 text-[11px] text-muted">管理员</span>
                    <span
                      v-if="personaByUserId.has(member.userId) && ui.showAiBadge"
                      class="ml-1 rounded bg-mention-soft px-1 py-0.5 text-[10px] text-mention"
                    >
                      AI
                    </span>
                  </p>
                  <p class="truncate text-[11px] text-muted">
                    <template v-if="member.muteUntil && member.muteUntil > Date.now()">已禁言</template>
                    <template v-else>{{ member.user?.bio || (personaByUserId.has(member.userId) ? '会按自己的心情接话' : '') }}</template>
                  </p>
                </div>

                <div v-if="canManage && member.userId !== me?.userId" class="flex shrink-0 flex-wrap items-center justify-end gap-0.5">
                  <button
                    v-if="isOwner && member.role === 'member'"
                    type="button"
                    class="rounded-md px-1.5 py-1 text-[11px] text-muted hover:bg-surface-3 hover:text-text"
                    @click="setRole(member, 'admin')"
                  >
                    设为管理员
                  </button>
                  <button
                    v-else-if="isOwner && member.role === 'admin'"
                    type="button"
                    class="rounded-md px-1.5 py-1 text-[11px] text-muted hover:bg-surface-3 hover:text-text"
                    @click="setRole(member, 'member')"
                  >
                    取消管理员
                  </button>
                  <button
                    type="button"
                    class="rounded-md px-1.5 py-1 text-[11px] text-muted hover:bg-surface-3 hover:text-text"
                    @click="toggleMute(member)"
                  >
                    {{ member.muteUntil && member.muteUntil > Date.now() ? '解除禁言' : '禁言 1 小时' }}
                  </button>
                  <button
                    type="button"
                    class="rounded-md p-1 text-muted hover:bg-surface-3 hover:text-danger"
                    title="移出群聊"
                    @click="kick(member)"
                  >
                    <Icon name="close" :size="13" />
                  </button>
                </div>
              </div>
            </section>

            <!-- 添加成员 -->
            <section v-if="canManage" class="enter-rise rounded-xl bg-surface-2 p-4">
              <p class="mb-2 text-[13px] font-medium text-text-strong">添加成员</p>
              <div class="relative">
                <span class="absolute top-1/2 left-3 -translate-y-1/2 text-muted">
                  <Icon name="search" :size="15" />
                </span>
                <input
                  v-model="addKeyword"
                  type="search"
                  placeholder="搜索好友"
                  class="h-9 w-full rounded-lg border border-line bg-surface-2 pl-8 pr-3 text-[13px] outline-none focus:border-accent"
                />
              </div>

              <div v-if="addSelected.length > 0" class="mt-2 flex flex-wrap gap-1.5">
                <span
                  v-for="item in addSelected"
                  :key="item.id"
                  class="flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-[12px]"
                >
                  {{ item.name }}
                  <button type="button" class="text-muted hover:text-danger" @click="togglePickable(item)">
                    <Icon name="close" :size="11" />
                  </button>
                </span>
              </div>

              <div v-if="addKeyword" class="mt-2 max-h-40 space-y-0.5 overflow-auto">
                <p v-if="addResults.length === 0" class="py-2 text-center text-[12px] text-muted">
                  没有找到用户
                </p>
                <button
                  v-for="user in addResults"
                  :key="user.id"
                  type="button"
                  class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-surface-2"
                  @click="toggleUser(user)"
                >
                  <Avatar :name="user.displayName" :src="user.avatarUrl" :seed="user.id" :size="26" />
                  <span class="min-w-0 flex-1 truncate text-[13px] text-text-strong">
                    {{ user.displayName }}
                  </span>
                  <Icon v-if="addSelected.some((item) => item.id === user.id)" name="check" :size="14" class="text-accent" />
                </button>
              </div>

              <template v-if="addablePersonas.length > 0">
                <p class="mt-3 mb-1 text-[11px] font-medium tracking-wide text-muted">我的 AI 角色</p>
                <button
                  v-for="persona in addablePersonas"
                  :key="persona.id"
                  type="button"
                  class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-surface-2"
                  @click="togglePersona(persona)"
                >
                  <Avatar :name="persona.name" :src="persona.avatarUrl" :seed="persona.id" :size="26" />
                  <span class="min-w-0 flex-1 truncate text-[13px] text-text-strong">
                    {{ persona.name }}
                  </span>
                  <Icon
                    v-if="persona.userId && addSelected.some((item) => item.id === persona.userId)"
                    name="check"
                    :size="14"
                    class="text-accent"
                  />
                </button>
              </template>

              <button
                type="button"
                class="mt-3 w-full rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-accent-text disabled:opacity-50"
                :disabled="addSelected.length === 0 || adding"
                @click="addMembers"
              >
                {{ adding ? '添加中…' : `添加 ${addSelected.length || ''} 位成员` }}
              </button>
            </section>

            <!-- 危险操作 -->
            <section class="enter-rise rounded-xl bg-surface-2 p-4">
              <p class="mb-2 text-[13px] font-medium text-text-strong">群管理</p>

              <div v-if="isOwner" class="space-y-2">
                <button
                  type="button"
                  class="flex w-full items-center justify-between rounded-lg bg-surface-3 px-3 py-2 text-[13px] text-text hover:brightness-[1.05]"
                  @click="transferOpen = !transferOpen"
                >
                  转让群主
                  <Icon name="chevronDown" :size="14" />
                </button>
                <div v-if="transferOpen" class="rounded-lg bg-surface-2 p-1">
                  <p v-if="transferCandidates.length === 0" class="px-2 py-2 text-[12px] text-muted">
                    群里还没有其他真人成员
                  </p>
                  <button
                    v-for="member in transferCandidates"
                    :key="member.userId"
                    type="button"
                    class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-surface"
                    @click="transferTo(member)"
                  >
                    <Avatar :name="displayName(member)" :src="member.user?.avatarUrl" :seed="member.userId" :size="24" />
                    <span class="truncate text-[13px] text-text">{{ displayName(member) }}</span>
                  </button>
                </div>

                <button
                  type="button"
                  class="w-full rounded-lg border border-danger/40 px-3 py-2 text-[13px] text-danger hover:bg-danger/10"
                  @click="dissolve"
                >
                  {{ dissolveArmed ? '再点一次确认解散（不可恢复）' : '解散群聊' }}
                </button>
              </div>

              <button
                v-else
                type="button"
                class="w-full rounded-lg bg-surface-3 px-3 py-2 text-[13px] text-text hover:brightness-[1.05]"
                @click="leave"
              >
                退出群聊
              </button>
            </section>
          </template>

          <section class="enter-rise rounded-xl bg-surface-2">
            <button
              type="button"
              :aria-expanded="attachmentsOpen"
              class="flex w-full items-center gap-2 rounded-xl px-4 py-3 text-left text-[13px] font-medium text-text-strong hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              @click="attachmentsOpen = !attachmentsOpen"
            >
              <Icon name="paperclip" :size="16" class="text-muted" />
              <span class="flex-1">图片与文件</span>
              <Icon :name="attachmentsOpen ? 'chevronDown' : 'chevronRight'" :size="15" class="text-muted" />
            </button>
            <ConversationAttachments
              v-if="attachmentsOpen"
              :conversation-id="conversationId"
              :server-id="servers.currentId"
              :user-id="me?.userId"
              @jump="jumpToAttachment"
            />
          </section>

          <!-- 通知：所有会话类型都能单独设置，AI 会话也不会因为全局开关被忽略 -->
          <section v-if="me" class="enter-rise rounded-xl bg-surface-2 p-4">
            <p class="text-[13px] font-medium text-text-strong">消息通知</p>
            <p class="mt-0.5 mb-3 text-[12px] text-muted">
              只影响这个会话的系统提醒，设置页里的免打扰仍然优先
            </p>
            <div class="grid grid-cols-2 gap-1.5">
              <button
                v-for="option in notificationOptions"
                :key="option.label"
                type="button"
                class="rounded-lg border px-2.5 py-2 text-left transition-colors"
                :class="
                  notificationLevel === option.key
                    ? 'border-accent bg-accent-soft'
                    : 'border-line bg-surface-2 hover:border-accent/50'
                "
                @click="setNotificationLevel(option.key)"
              >
                <span
                  class="block text-[13px]"
                  :class="notificationLevel === option.key ? 'font-medium text-accent' : 'text-text'"
                >
                  {{ option.label }}
                </span>
                <span class="mt-0.5 block text-[11px] text-muted">{{ option.hint }}</span>
              </button>
            </div>
          </section>
        </template>
      </div>
    </div>
  </div>

  <Teleport to="body">
    <div
      v-if="ui.isMobile && isAiConversation && activePanel"
      class="animate-fade-in fixed inset-0 z-40 flex items-end bg-[var(--scrim)]"
      @click.self="activePanel = null"
    >
      <div
        class="animate-sheet-up flex max-h-[85dvh] w-full flex-col overflow-hidden rounded-t-2xl bg-surface-2 shadow-xl"
      >
        <MemoryPanel
          v-if="activePanel === 'memory'"
          :key="turnMemoryMessageId ?? conversationId"
          mobile
          :conversation-id="conversationId"
          :message-id="turnMemoryMessageId"
          @show-all="showAllMemories"
          @close="activePanel = null"
        />
        <SchedulePanel
          v-else
          mobile
          :conversation-id="conversationId"
          @close="activePanel = null"
        />
      </div>
    </div>
  </Teleport>
</template>
