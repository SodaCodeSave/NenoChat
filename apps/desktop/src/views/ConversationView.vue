<script setup lang="ts">
import { worldApi } from '@/api/world'
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { errorText } from '@/api/error-display'
import { aiApi } from '@/api/ai'
import { resolveFileUrl } from '@/api/http'
import { messageApi, conversationApi } from '@/api/endpoints'
import { canEditMessage } from '@/composables/message-edit'
import { useRoute, useRouter } from 'vue-router'
import { ChatMode, SenderType, ulid, type AttachmentRef, type Message, type Sticker } from '@nenochat/shared'
import ChatHeader from '@/components/chat/ChatHeader.vue'
import { resolveGenerationPhase } from '@/components/chat/generation-phase'
import MemberSidebar from '@/components/chat/MemberSidebar.vue'
import MemberProfileDialog from '@/components/chat/MemberProfileDialog.vue'
import ConversationSearchPanel from '@/components/chat/ConversationSearchPanel.vue'
import MessageList from '@/components/chat/MessageList.vue'
import MessageInput from '@/components/chat/MessageInput.vue'
import {
  listModelCandidates,
  runModelCommand,
  SLASH_HELP_TEXT,
  type SlashCommandPayload,
} from '@/components/chat/slash-commands'
import PinnedMessagesPanel from '@/components/chat/PinnedMessagesPanel.vue'
import ReplySuggestions from '@/components/chat/ReplySuggestions.vue'
import MessageContextMenu from '@/components/chat/MessageContextMenu.vue'
import MessageSelectionBar from '@/components/chat/MessageSelectionBar.vue'
import ForwardDialog from '@/components/chat/ForwardDialog.vue'
import ChatScreenshotSheet from '@/components/chat/ChatScreenshotSheet.vue'
import DebugInfoBar from '@/components/chat/DebugInfoBar.vue'
import NenoGuide from '@/components/ai/NenoGuide.vue'
import Icon from '@/components/ui/Icon.vue'
import type { IconName } from '@/components/ui/icons'
import { useConversationTitle } from '@/composables/conversation'
import { useMessageDisplay } from '@/composables/message-display'
import { useImageZoom } from '@/composables/use-image-zoom'
import { prefersReducedMotion } from '@/composables/motion'
import { collectGalleryUrls } from '@/composables/gallery'
import { useAuthStore } from '@/stores/auth'
import { useAgentStore } from '@/stores/agent'
import { useAiStore } from '@/stores/ai'
import { useConversationsStore } from '@/stores/conversations'
import { useDebugStore } from '@/stores/debug'
import { useMembersStore } from '@/stores/members'
import type { MemberWithUser } from '@/stores/members'
import { useMessagesStore, type FailedComposerMessage } from '@/stores/messages'
import { useServersStore } from '@/stores/servers'
import { useSystemNotificationsStore } from '@/stores/system-notifications'
import { useTypingStore } from '@/stores/typing'
import { useUiStore } from '@/stores/ui'
import WorldChatSceneStrip from '@/components/world/WorldChatSceneStrip.vue'
import { useWorldChatScene } from '@/composables/world-chat-scene'

/** 单次转发条数上限，与服务端 ForwardMessagesSchema 一致 */
const FORWARD_MAX = 50

const route = useRoute()
const router = useRouter()

const auth = useAuthStore()
const agent = useAgentStore()
const ai = useAiStore()
const conversations = useConversationsStore()
const members = useMembersStore()
const messages = useMessagesStore()
const serverStore = useServersStore()
const debug = useDebugStore()
const typing = useTypingStore()
const notifications = useSystemNotificationsStore()
const ui = useUiStore()

const conversationId = computed(() => String(route.params.conversationId ?? ''))

const conversation = computed(() => conversations.byId.get(conversationId.value) ?? null)
const isGroup = computed(() => conversation.value?.type === 'group')
const isAi = computed(() => conversation.value?.type === 'ai')

/** 发送失败的消息不进消息列表，也不参与选择与截图 */
const allMessages = computed(() =>
  messages
    .messagesOf(conversationId.value)
    // 被重生成替换掉的旧回复只是留在库里供分支切换，聊天记录里不该出现
    .filter((message) => message.localStatus !== 'failed' && !message.replacedAt),
)

const { scene: worldScene, worldId, worldActors, refresh: refreshWorldScene } = useWorldChatScene(() => {
  const owner = auth.draftOwner
  const id = conversationId.value
  if (!id || !isAi.value || !ui.nenoWorldEnabled || !auth.isAuthenticated || !owner) return null
  return { key: JSON.stringify([...owner, id]), conversationId: id }
})

watch(() => JSON.stringify([auth.draftOwner, conversationId.value, auth.isAuthenticated]), (scope) => {
  if (!auth.isAuthenticated || !auth.draftOwner || !conversationId.value) return
  void ai.refreshChatModes(() => scope === JSON.stringify([auth.draftOwner, conversationId.value, auth.isAuthenticated]))
}, { immediate: true })

async function openWorld(): Promise<void> {
  const id = worldId.value
  const cid = conversationId.value
  const authScope = JSON.stringify(auth.draftOwner)
  if (!id || !cid) return
  let focusActor: string | null = null
  try {
    const binding = await worldApi.sessionWorld(cid)
    if (binding.world?.id === id) focusActor = binding.actorId
  } catch { /* 旧服务端和网络失败仍可打开地图。 */ }
  if (cid !== conversationId.value || id !== worldId.value || authScope !== JSON.stringify(auth.draftOwner)) return
  await router.push({ path: '/world/' + encodeURIComponent(id), query: focusActor ? { visit: focusActor } : {} })
}

/** AI 会话当前的对话模式：头部居中的胶囊选择器 */
const chatMode = computed(() => ai.chatModeOf(conversationId.value))
const isSceneMode = computed(() => isAi.value && ui.roleplayEnabled && chatMode.value === ChatMode.Roleplay)
const ordinarySceneActions = computed(() =>
  isSceneMode.value && (!ui.nenoWorldEnabled || worldId.value === null),
)
const sceneNoteEnabled = computed(() => {
  const persona = ai.personaOf(conversationId.value)
  // 旧服务端或绑定查询未返回时也能看到入口，发送前仍由专用接口核对资格。
  return isSceneMode.value && (!ui.nenoWorldEnabled || !worldId.value) && !persona?.isSystem && !persona?.isAssistant
})

async function changeChatMode(mode: ChatMode): Promise<void> {
  if (!isAi.value || mode === chatMode.value) return
  try {
    await ai.setChatMode(conversationId.value, mode)
    await refreshWorldScene()
    showToast(mode === ChatMode.Roleplay ? '已进入场景扮演' : '已切回日常对话')
  } catch (e) {
    showToast(errorText(e, '切换失败'))
  }
}

async function endWorldScene(): Promise<void> {
  if (!isSceneMode.value || !worldId.value) return
  if (!window.confirm('结束当前场景，切回日常对话？')) return
  await changeChatMode(ChatMode.Daily)
}

/** 助手会话还没配好模型时，输入框退化成配置表单，不再当聊天用 */
const agentGuide = computed(
  () => agent.isAgentConversation(conversationId.value) && !agent.configured,
)
const composerDisabled = computed(
  () => (agentGuide.value && !agent.inputEnabled) || !auth.isAuthenticated,
)
const composerPlaceholder = computed(() => {
  // 离线态只读：输入框保留占位文案说明原因，别让人写完才被拦
  if (auth.isOffline) return '离线中，只能查看历史消息'
  if (agentGuide.value) return agent.placeholder
  if (isAi.value) return ui.isMobile ? '和 AI 说点什么' : '和 AI 说点什么，长回复会自动分条'
  return '输入消息'
})

const replyTo = ref<Message | null>(null)
const editing = ref<Message | null>(null)
/**
 * 桌面端成员栏开合：跟着本机偏好走，换会话不会自己弹回来。
 * 手机端没有常驻侧栏，用下面的抽屉开关。
 */
const showMembers = computed({
  get: () => ui.membersPanelOpen,
  set: (value: boolean) => ui.setMembersPanelOpen(value),
})
/** 手机端用抽屉承载成员面板 */
const mobileMembersOpen = ref(false)
/** 抽屉收起动画：先滑回右侧再卸载 */
const mobileMembersClosing = ref(false)
let mobileMembersTimer = 0

function closeMobileMembers(): void {
  if (!mobileMembersOpen.value || mobileMembersClosing.value) return
  mobileMembersClosing.value = true
  window.clearTimeout(mobileMembersTimer)
  mobileMembersTimer = window.setTimeout(() => {
    mobileMembersOpen.value = false
    mobileMembersClosing.value = false
  }, 200)
}

const membersPanelActive = computed(() =>
  ui.isMobile ? mobileMembersOpen.value : showMembers.value,
)
/** 发送失败只在这一轮有效；流式生成失败由 ai store 推送，两者都展示在同一条错误栏 */
const sendError = ref<unknown>(null)
const failedReply = computed(() => {
  const failed = ai.failedReplies[conversationId.value]
  if (!failed || !isAi.value) return null
  const rows = allMessages.value
  for (let i = rows.length - 1; i >= 0; i--) {
    const message = rows[i]!
    if (message.deletedAt || message.localStatus === 'pending') continue
    if (message.senderType === 'user' || message.senderType === 'ai') {
      return message.id === failed.userMessageId ? failed : null
    }
  }
  return null
})
const aiError = computed(() => failedReply.value
  ? null
  : sendError.value ?? (ai.lastErrorConversationId === conversationId.value ? ai.lastError : null))
const retryingReply = ref(false)

async function handleRetryReply(): Promise<void> {
  const failed = failedReply.value
  const id = conversationId.value
  if (!failed || retryingReply.value || turnBusy.value || auth.isOffline || ai.isGenerating(id)) return
  retryingReply.value = true
  sendError.value = null
  try {
    await ai.retryFailedReply(id, failed.userMessageId)
  } catch (e) {
    if (conversationId.value === id) showToast(errorText(e, '重试 AI 回复失败'))
  } finally {
    retryingReply.value = false
  }
}

async function handleStopGeneration(): Promise<void> {
  const id = conversationId.value
  try {
    await ai.stopServerTurn(id)
  } catch (e) {
    if (conversationId.value === id) showToast(errorText(e, '停止生成失败'))
  }
}

const messageList = ref<{
  scrollToBottom: (smooth?: boolean) => void
  scrollToBottomOnSend: () => void
  jumpTo: (id: string) => void
  fadeBranch: (id: string) => void
} | null>(null)
const messageInput = ref<InstanceType<typeof MessageInput> | null>(null)
const contextMenu = ref<{ message: Message; x: number; y: number } | null>(null)
const previewUrl = ref<string | null>(null)
const previewImage = ref<HTMLImageElement | null>(null)
/** 点开预览的缩略图位置，用来把大图从那里「长」出来、关闭时缩回去 */
const previewOrigin = ref<DOMRect | null>(null)
const previewClosing = ref(false)
const previewBackdrop = ref<HTMLElement | null>(null)
let previewCloseTimer = 0
/** 左右翻页换图不重播「从缩略图长出来」 */
let previewSkipIn = false
const zoom = useImageZoom({ imageRef: previewImage })
const zoomStyle = zoom.style
const toast = ref<{ text: string; icon?: IconName } | null>(null)

/**
 * 预览能翻页的图集：当前会话里全部图片附件，按消息顺序去重。
 * 从缩略图点开时定位到它本身，再左右翻到同会话的其它图。
 */
const previewList = ref<string[]>([])
const previewIndex = ref(0)
const previewTotal = computed(() => previewList.value.length)
const previewLabel = computed(() =>
  previewTotal.value > 1 ? `${previewIndex.value + 1}/${previewTotal.value}` : '',
)

const galleryUrls = computed(() =>
  collectGalleryUrls(allMessages.value, (url) => resolveFileUrl(url) ?? url),
)

/** 打开图片预览并复位缩放状态；不在图集里的图（表情包原图等）退化成单张 */
function openPreview(url: string, rect: DOMRect | null = null): void {
  const gallery = galleryUrls.value
  const index = gallery.indexOf(url)
  previewList.value = index >= 0 ? gallery : [url]
  previewIndex.value = index >= 0 ? index : 0
  zoom.reset()
  window.clearTimeout(previewCloseTimer)
  previewClosing.value = false
  previewOrigin.value = rect
  previewUrl.value = url
}

/** 预览缩放到缩略图的重叠量：位移取中心差，缩放取宽度比 */
function previewDelta(rect: DOMRect, origin: DOMRect): { dx: number; dy: number; scale: number } {
  return {
    dx: origin.left + origin.width / 2 - (rect.left + rect.width / 2),
    dy: origin.top + origin.height / 2 - (rect.top + rect.height / 2),
    scale: Math.max(0.05, Math.min(1, origin.width / Math.max(1, rect.width))),
  }
}

/** 大图从缩略图位置放大到位；图片还没解码完就等 load 再播 */
function animatePreviewIn(): void {
  const img = previewImage.value
  const origin = previewOrigin.value
  const backdrop = previewBackdrop.value
  if (!img || !origin || prefersReducedMotion() || typeof img.animate !== 'function') return
  backdrop?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' })
  const run = (): void => {
    const rect = img.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const { dx, dy, scale } = previewDelta(rect, origin)
    img.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(${scale})`, opacity: 0.55 },
        { transform: 'translate(0, 0) scale(1)', opacity: 1 },
      ],
      { duration: 260, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    )
  }
  if (img.complete && img.naturalWidth > 0) run()
  else img.addEventListener('load', run, { once: true })
}

/** 关闭预览：先让大图缩回缩略图、遮罩淡掉，再卸载浮层 */
function closePreview(): void {
  if (!previewUrl.value || previewClosing.value) return
  const img = previewImage.value
  const origin = previewOrigin.value
  window.clearTimeout(previewCloseTimer)
  if (!img || !origin || prefersReducedMotion() || typeof img.animate !== 'function') {
    previewUrl.value = null
    return
  }
  previewClosing.value = true
  const rect = img.getBoundingClientRect()
  const { dx, dy, scale } = previewDelta(rect, origin)
  img.animate(
    [
      { transform: 'translate(0, 0) scale(1)', opacity: 1 },
      { transform: `translate(${dx}px, ${dy}px) scale(${scale})`, opacity: 0 },
    ],
    { duration: 180, easing: 'ease-in', fill: 'forwards' },
  )
  previewBackdrop.value?.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: 180,
    easing: 'ease-in',
    fill: 'forwards',
  })
  previewCloseTimer = window.setTimeout(() => {
    previewUrl.value = null
    previewClosing.value = false
  }, 180)
}

/** 左右翻页：到头循环，翻页时缩放与手指状态一起复位，避免上一张的放大量带到下一张 */
function stepPreview(delta: number): void {
  if (previewTotal.value <= 1) return
  const next = (previewIndex.value + delta + previewTotal.value) % previewTotal.value
  previewIndex.value = next
  zoom.reset()
  previewSkipIn = true
  previewUrl.value = previewList.value[next] ?? null
}
let toastTimer = 0

/* --------------------------- 多选 / 转发 / 截图 --------------------------- */

const selectionMode = ref(false)
const selectedIds = ref<Set<string>>(new Set())

/** 转发对话框：待转发的消息 id 与开关 */
const forwardOpen = ref(false)
const forwardMessageIds = ref<string[]>([])
/** 截图：参与合成的消息 id 与开关 */
const screenshotOpen = ref(false)
const screenshotIds = ref<Set<string>>(new Set())

const titleOf = useConversationTitle()
/** 置顶列表要显示发送者，复用消息列表同一套解析 */
const { senderName, senderAvatar } = useMessageDisplay(() => allMessages.value)
const conversationTitle = computed(() =>
  conversation.value ? titleOf(conversation.value) : '聊天记录',
)

function enterSelectionMode(messageId?: string): void {
  selectionMode.value = true
  selectedIds.value = new Set(messageId ? [messageId] : [])
}

function exitSelectionMode(): void {
  selectionMode.value = false
  selectedIds.value = new Set()
}

/** 系统与撤回消息不参与多选，点选静默忽略 */
function toggleSelect(messageId: string): void {
  const message = allMessages.value.find((m) => m.id === messageId)
  if (!message || message.deletedAt || message.type === 'system') return
  const next = new Set(selectedIds.value)
  if (next.has(messageId)) next.delete(messageId)
  else next.add(messageId)
  selectedIds.value = next
}

async function deleteSelectedMessages(ids: string[], confirmed = false): Promise<void> {
  const conversationId = conversation.value?.id
  if (!conversationId || !ids.length) return
  if (!confirmed && !window.confirm(`删除选中的 ${ids.length} 条消息？仅对自己生效。`)) return
  try {
    await messages.deleteMessages(conversationId, ids)
    for (const id of ids) conversations.noteDeletedMessage(conversationId, id)
    exitSelectionMode()
    showToast('已删除消息')
  } catch {
    showToast('删除失败，请重试')
  }
}

/** 打开转发对话框；超出服务端单次上限时直接提示 */
function openForward(messageIds: string[]): void {
  if (messageIds.length === 0) return
  if (messageIds.length > FORWARD_MAX) {
    showToast(`一次最多转发 ${FORWARD_MAX} 条消息`)
    return
  }
  forwardMessageIds.value = messageIds
  forwardOpen.value = true
}

/** 参与截图的消息：按 seq 升序，过滤不可选消息 */
const screenshotSource = computed(() =>
  allMessages.value
    .filter((m) => screenshotIds.value.has(m.id) && !m.deletedAt && m.type !== 'system')
    .sort((a, b) => a.seq - b.seq),
)

function openScreenshot(messageIds: string[]): void {
  if (messageIds.length === 0) return
  screenshotIds.value = new Set(messageIds)
  screenshotOpen.value = true
}

async function performForward(targets: string[]): Promise<void> {
  await messages.forwardMessages(forwardMessageIds.value, targets)
  showToast(`已转发到 ${targets.length} 个会话`)
  exitSelectionMode()
}

function onScreenshotSaved(target: 'desktop' | 'android' | 'browser'): void {
  showToast(target === 'android' ? '已保存到相册' : target === 'desktop' ? '已保存' : '已开始下载')
}

/** 轻提示：给了 icon 就带个状态图标，时长可按反馈类型放宽（复制类留 2.5s） */
function showToast(text: string, options?: { icon?: IconName; duration?: number }): void {
  toast.value = { text, icon: options?.icon }
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toast.value = null
  }, options?.duration ?? 1800)
}

/** 预览打开期间：Esc 关闭，← → 翻页；监听随预览开关挂卸，不常驻 */
function onPreviewKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    closePreview()
    return
  }
  if (previewTotal.value <= 1) return
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    stepPreview(-1)
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    stepPreview(1)
  }
}

watch(previewUrl, async (url) => {
  if (!url) {
    window.removeEventListener('keydown', onPreviewKeydown)
    return
  }
  window.addEventListener('keydown', onPreviewKeydown)
  if (previewSkipIn) {
    previewSkipIn = false
    return
  }
  await nextTick()
  animatePreviewIn()
})

/** 进入会话时的已读位置：未读分隔线画在它之后 */
const unreadAfterSeq = ref<number | null>(null)

/* ----------------------------- 会话内搜索 ----------------------------- */

const searchOpen = ref(false)

/** Ctrl/Cmd+F 打开会话内搜索；浏览器自带的页内查找在这里没有意义 */
function onSearchShortcut(event: KeyboardEvent): void {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return
  if (event.key.toLowerCase() !== 'f') return
  if (!conversation.value) return
  event.preventDefault()
  searchOpen.value = true
}

/** 命中项直接落到消息列表：loaded 范围内就地滚过去，不在则补拉上下文 */
function onSearchJump(messageId: string): void {
  messageList.value?.jumpTo(messageId)
}

/* ----------------------------- 置顶消息 ----------------------------- */

/* --------------------------- 重生成与分支 --------------------------- */

/** 最后一条可见的 AI 回复：重新生成与接着写只对它开放 */
const lastReplyId = computed<string | null>(() => {
  const list = allMessages.value
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const message = list[index]!
    if (message.senderType === SenderType.System) continue
    return message.senderType === SenderType.Ai ? message.id : null
  }
  return null
})

/** 同槽位的候选回复：只有重生成过才会多于一条 */
const branchInfo = ref<{ ids: string[]; index: number } | null>(null)

async function loadBranches(messageId: string | null): Promise<void> {
  if (!messageId) {
    branchInfo.value = null
    return
  }
  try {
    const { branches, activeId } = await messageApi.branches(messageId)
    if (branches.length < 2) {
      branchInfo.value = null
      return
    }
    const index = branches.findIndex((branch) => branch.id === activeId)
    branchInfo.value = { ids: branches.map((branch) => branch.id), index: index < 0 ? 0 : index }
  } catch {
    // 分支只是附加信息，取不到就不显示切换器，别影响正常阅读
    branchInfo.value = null
  }
}

watch(lastReplyId, (id) => void loadBranches(id), { immediate: true })

/** 切到上一条/下一条候选回复：服务端挪 replaced_at，本端重新拉最近的记录 */
async function switchBranch(delta: number): Promise<void> {
  const info = branchInfo.value
  if (!info) return
  const next = info.index + delta
  const target = info.ids[next]
  if (!target) return
  const activeConversation = conversationId.value
  try {
    await messageApi.activateBranch(target)
    await messages.loadInitial(activeConversation, { force: true })
    await nextTick()
    if (conversationId.value === activeConversation) messageList.value?.fadeBranch(target)
  } catch (e) {
    showToast(errorText(e, '切换回复失败'))
  }
}

async function handleRegenerate(messageId: string): Promise<void> {
  try {
    await ai.regenerate(conversationId.value, messageId)
  } catch (e) {
    showToast(errorText(e, '重新生成失败'))
  }
}

async function handleContinueWriting(): Promise<void> {
  try {
    await ai.continueTurn(conversationId.value)
  } catch (e) {
    showToast(errorText(e, '继续生成失败'))
  }
}

const pinnedMessages = ref<Message[]>([])
const pinsOpen = ref(false)
const pinsLoading = ref(false)

/** 拉一次本会话的置顶消息：服务端早已支持，头部入口按数量显隐 */
async function loadPinned(): Promise<void> {
  const id = conversationId.value
  if (!id) return
  pinsLoading.value = true
  try {
    const result = await messageApi.pins(id)
    // 会话已经切走就丢掉这份结果，别把别的会话的置顶写进来
    if (id === conversationId.value) pinnedMessages.value = result.messages
  } catch {
    if (id === conversationId.value) pinnedMessages.value = []
  } finally {
    pinsLoading.value = false
  }
}

function onPinnedUnpin(messageId: string): void {
  void handlePin(messageId)
}

/* ----------------------------- 成员资料 ----------------------------- */

const profileTarget = ref<MemberWithUser | null>(null)
const profileOpen = ref(false)

/** 点成员头像/名字：打开资料卡；不在成员表里的人（如 AI 影子账号）静默忽略 */
function openMemberProfile(userId: string): void {
  const member = members.memberIndex(conversationId.value).get(userId)
  if (!member) return
  profileTarget.value = member
  profileOpen.value = true
}

async function directWith(userId: string): Promise<void> {
  try {
    const created = await conversationApi.create({ type: 'direct', targetUserId: userId })
    await conversations.refresh()
    await router.push(`/c/${created.conversation.id}`)
  } catch (e) {
    showToast(errorText(e, '无法打开私聊'))
  }
}

const messageBucket = computed(() => messages.buckets[conversationId.value])
const hasMoreOlder = computed(() => messageBucket.value?.hasMoreOlder ?? false)
const messagesLoading = computed(() => messageBucket.value?.loading ?? false)
const highlightId = computed(() => (typeof route.query.m === 'string' ? route.query.m : null))

const memberGroups = computed(() => members.groupedOf(conversationId.value))

/** 调试模式开着时预取本会话的用量汇总与群聊决策记录 */
const debugMode = computed(() => ai.globalSettings?.debugMode ?? false)

watch(
  () => [conversationId.value, debugMode.value, isGroup.value] as const,
  ([id, on, group]) => {
    if (!id || !on) return
    void debug.loadSummary(id)
    if (group) void debug.loadDecisions(id)
  },
  { immediate: true },
)

/** GalGame 模式的候选：只在 AI 单聊、且模式开着时展示 */
const galgameEnabled = computed(() => ai.globalSettings?.galgameEnabled ?? false)
const replySuggestions = computed(() =>
  isAi.value && galgameEnabled.value ? (ai.suggestions[conversationId.value] ?? []) : [],
)
const suggestionLoading = computed(
  () =>
    isAi.value &&
    galgameEnabled.value &&
    Boolean(ai.suggestionLoading[conversationId.value]) &&
    replySuggestions.value.length === 0,
)

// 关掉模式时把已经挂在界面上的候选一起撤掉，重新打开不留旧内容
watch(galgameEnabled, (on) => {
  if (!on) ai.clearSuggestions(conversationId.value)
})

/** 点击候选即发送：与手动输入走同一条发送路径，输入框负责清空与失败回填 */
function handleSuggestionPick(text: string): void {
  if (!text.trim()) return
  // 快捷回复永远是「发一条新消息」，不能落进编辑态把上一条改掉
  editing.value = null
  ai.clearSuggestions(conversationId.value)
  messageInput.value?.sendText(text)
}

/** AI 生成中的占位行状态：思考阶段灰字，流式出字后跟着长 */
const aiStreamRow = computed(() => {
  if (!isAi.value) return null
  const stream = ai.streaming[conversationId.value]
  const text = ai.streamingDisplayText(stream)
  const generating = ai.isGenerating(conversationId.value)
  if (!generating && !text) return null
  return { generationId: stream?.generationId ?? '', text, pending: !text }
})

/** AI 正在生成：头部显示输入中提示 */
const aiGenerating = computed(() => isAi.value && ai.isGenerating(conversationId.value))

/** 生成阶段：驱动头部输入中动画与文案 */
const generationPhase = computed(() => {
  const id = conversationId.value
  return resolveGenerationPhase({
    generating: ai.isGenerating(id),
    hasText: ai.streamingDisplayText(ai.streaming[id]).length > 0,
    toolCategory: ai.toolCategoryLive[id] ?? null,
    hasAction: Boolean(ai.toolLive[id] || ai.connectorLive[id]),
  })
})

const typingNames = computed(() => {
  const ids = typing.activeIn(conversationId.value).filter((id) => id !== auth.user?.id)
  // 成员索引是 O(1) 查表：输入中的每个人都要查一次，不能用数组 find 扫
  const index = members.memberIndex(conversationId.value)
  return ids
    .map((id) => {
      const member = index.get(id)
      return member ? members.displayName(member) : null
    })
    .filter((name): name is string => Boolean(name))
})

async function ensureConversation(): Promise<void> {
  if (!conversation.value) {
    // 离线时列表只来自本地镜像，拉不到新版也不能把人踢回首页
    await conversations.refresh().catch(() => undefined)
    if (!conversations.byId.get(conversationId.value) && !auth.isOffline) {
      await router.replace('/')
      return
    }
  }
  if (!conversation.value || auth.isOffline) return
  // 当前模式看不到这条会话（例如关闭扮演后还停在角色会话里）：回首页，
  // 避免在已经隐藏的角色会话里继续发消息。角色表可能还没拉全，先对齐一次再判断。
  if (!conversations.isVisible(conversation.value)) {
    await ai.load(true).catch(() => undefined)
    if (!conversation.value || !conversations.isVisible(conversation.value)) {
      await router.replace('/')
    }
  }
}

async function loadConversation(): Promise<void> {
  const id = conversationId.value
  if (!id) return

  conversations.setActive(id)
  await ensureConversation()
  if (!conversation.value) return

  // 成员与消息都先读本地镜像，远端失败不阻断打开会话
  if (isGroup.value) {
    await members.load(id, true).catch(() => undefined)
  } else if (conversation.value?.type === 'direct') {
    await members.load(id).catch(() => undefined)
  }

  if (isAi.value) {
    // 通用助手可能是刚在服务端建出来的，本地角色表还没有它；缺角色时强制拉一次
    if (ai.providers.length === 0 || !ai.personaOf(id)) {
      await ai.load(true).catch(() => undefined)
    }
    // 打开会话就把当天日程准备好，第一次回复才能贴合角色此刻的状态；
    // 通用助手是独立智能体，没有角色日程
    const persona = ai.personaOf(id)
    if (persona && !persona.isAssistant) void ai.ensureSchedule(persona.id).catch(() => undefined)
  }

  // 一个会话一条消息流：已预载时直接用内存数据，新消息由 WS 同步
  await messages.loadInitial(id).catch(() => undefined)

  // 从搜索结果跳进来：目标消息不在最近一页时，把它所在的上下文补进来
  const focusId = highlightId.value
  if (focusId && !messages.messagesOf(id).some((message) => message.id === focusId)) {
    await messages.loadAround(id, focusId).catch(() => undefined)
  }

  // 打开会话即把已读推进到最新一条，不必等用户滚动。
  // 先快照已读位置：markRead 会把它清零，之后就没有「从哪开始是新的」可画了
  const before = conversations.byId.get(id)
  unreadAfterSeq.value =
    before && (before.unreadCount ?? 0) > 0 ? (before.myLastReadSeq ?? 0) : null

  // 置顶消息与消息流并行拉：列表为空时头部入口自动不出现
  void loadPinned()

  const list = messages.messagesOf(id)
  const last = list[list.length - 1]
  if (!focusId && last && conversationId.value === id) {
    await conversations.markRead(id, last.seq)
    notifications.dismiss(id)
  }
}

/** 记住当前会话：整页卸载时 watch 不会再触发，靠它补清 typing 状态 */
let activeConversationId = ''

watch(
  conversationId,
  async (next, prev) => {
    // 离开旧会话时把输入状态与兜底定时器一并清掉
    if (prev && prev !== next) typing.clear(prev)
    activeConversationId = next
    sendError.value = null
    replyTo.value = null
    editing.value = null
    unreadAfterSeq.value = null
    pinnedMessages.value = []
    pinsOpen.value = false
    searchOpen.value = false
    exitSelectionMode()
    if (prev && prev !== next) ai.clearSuggestions(prev)
    await loadConversation()
  },
  { immediate: true },
)

/** 手机端没有常驻侧栏，头部按钮改为开关抽屉 */
function toggleMembers(): void {
  if (ui.isMobile) {
    if (mobileMembersOpen.value) {
      closeMobileMembers()
      return
    }
    window.clearTimeout(mobileMembersTimer)
    mobileMembersClosing.value = false
    mobileMembersOpen.value = true
    return
  }
  ui.toggleMembersPanel()
}

/** 失败的提交不进入聊天记录或草稿，只在本次客户端运行内显示。 */
const turnBusy = ref(false)
const retryingNonce = ref<string | null>(null)
const failedSubmissions = computed(() => {
  const confirmed = new Set(allMessages.value.filter((m) => m.localStatus !== 'pending').map((m) => m.clientNonce))
  return (messages.failedComposer[conversationId.value] ?? []).filter((item) => !confirmed.has(item.clientNonce))
})

async function submitComposerMessage(id: string, item: FailedComposerMessage, fromInput: boolean): Promise<void> {
  const account = auth.user?.id
  const server = serverStore.currentId
  const sameAccount = () => auth.user?.id === account && serverStore.currentId === server
  const current = () => sameAccount() && conversationId.value === id
  const finish = () => {
    if (fromInput && current()) messageInput.value?.finishSend()
  }
  if (turnBusy.value) {
    finish()
    if (fromInput || item.directType) messages.rememberComposerFailure(id, { ...item, reason: '上一条消息还在处理' })
    return
  }
  turnBusy.value = true
  if (!fromInput) retryingNonce.value = item.clientNonce
  let sent = false
  const needsAiReply = !item.directType && conversations.byId.get(id)?.type === 'ai'
  const onSent = () => {
    sent = true
    if (current() && item.sceneNote) messageInput.value?.consumeSceneNote(item.sceneNote)
    if (sameAccount()) messages.dismissComposerFailure(id, item.clientNonce)
    finish()
  }
  if (current()) sendError.value = null
  const images = item.attachments?.some((attachment) => attachment.kind === 'image')
  messages.stageSend({
    conversationId: id,
    clientNonce: item.clientNonce,
    content: item.content,
    type: item.directType ?? (images ? 'image' : 'text'),
    meta: {
      ...(item.mentions ? { mentions: item.mentions.userIds, mentionAll: item.mentions.mentionAll } : {}),
      ...(item.actorMentions?.length ? { actorMentions: item.actorMentions } : {}),
      ...(item.attachments?.length ? { attachments: item.attachments } : {}),
      ...(item.stickerId ? { stickerId: item.stickerId } : {}),
    },
    replyToId: item.replyTo?.id ?? null,
    composerSend: true,
  })
  finish()
  if (current()) void nextTick(() => {
    if (current()) messageList.value?.scrollToBottomOnSend()
  })
  try {
    if (needsAiReply) {
      const extra = item.actorMentions?.length ? { actorMentions: item.actorMentions } : undefined
      await ai.sendTurn(id, item.content, item.replyTo, item.attachments, extra, onSent, item.clientNonce, item.sceneNote)
    } else {
      typing.stopTyping(id)
      await messages.send({
        conversationId: id,
        clientNonce: item.clientNonce,
        content: item.content,
        type: item.directType,
        meta: {
          ...(item.mentions ? { mentions: item.mentions.userIds, mentionAll: item.mentions.mentionAll } : {}),
          ...(item.attachments?.length ? { attachments: item.attachments } : {}),
          ...(item.stickerId ? { stickerId: item.stickerId } : {}),
        },
        replyToId: item.replyTo?.id ?? null,
        composerSend: true,
      })
      onSent()
    }
  } catch (e) {
    if (!sameAccount()) return
    const reason = errorText(e, sent ? 'AI 生成失败' : '发送失败')
    if (sent) {
      if (current()) {
        sendError.value = e ?? reason
        showToast('消息已发送，AI 回复未生成')
      }
    } else {
      messages.discardStagedSend(id, item.clientNonce)
      messages.rememberComposerFailure(id, { ...item, reason })
    }
  } finally {
    finish()
    turnBusy.value = false
    retryingNonce.value = null
  }
}

/** /model 的候选模型：账号下各服务商启用的模型，同名模型按 供应商/模型名 区分 */
const slashModelCandidates = computed(() => listModelCandidates(ai.providers, ai.modelsByProvider))

/** 输入框里的斜杠指令：只提示结果，不会发成消息 */
async function handleCommand(payload: SlashCommandPayload): Promise<void> {
  if (payload.name === 'help') {
    showToast(SLASH_HELP_TEXT, { duration: 4000 })
    return
  }
  if (payload.name === 'unknown') {
    showToast(`未知指令 ${payload.raw}，输入 /help 查看可用指令`, { duration: 2600 })
    return
  }
  try {
    const persona = await ai.resolvePersona(conversationId.value)
    const result = await runModelCommand(payload.args, {
      persona,
      providers: ai.providers,
      modelsByProvider: ai.modelsByProvider,
      settings: ai.globalSettings,
      updatePersona: async (personaId, patch) =>
        (await aiApi.updatePersona(personaId, patch)).persona,
      applyPersona: (next) => ai.applyPersona(next),
    })
    showToast(result.message, {
      icon: result.ok ? 'check' : undefined,
      duration: result.duration,
    })
  } catch (e) {
    showToast(errorText(e, '切换模型失败'))
  }
}

async function handleSend(
  content: string,
  mentions?: { userIds: string[]; mentionAll: boolean },
  attachments?: AttachmentRef[],
  actorMentions?: string[],
  sceneNote?: string,
): Promise<void> {
  const id = conversationId.value
  if (editing.value || agentGuide.value) {
    try {
      if (editing.value) {
        const target = editing.value
        editing.value = null
        await messages.edit(target.id, content)
      } else if (!(await agent.submitKey(content))) {
        showToast(errorText(agent.error, '验证失败'))
      }
    } catch (e) {
      showToast(errorText(e, '操作失败'))
    } finally {
      if (conversationId.value === id) messageInput.value?.finishSend()
    }
    return
  }
  const item = { clientNonce: ulid(), content, reason: '', replyTo: replyTo.value, mentions, attachments, actorMentions, ...(sceneNote ? { sceneNote } : {}) }
  replyTo.value = null
  await submitComposerMessage(id, item, true)
}

function retrySubmission(item: FailedComposerMessage): void {
  if (turnBusy.value || aiGenerating.value || composerDisabled.value) return
  void submitComposerMessage(conversationId.value, item, false)
}

async function handleAttachment(payload: {
  attachment: AttachmentRef
  type: 'image' | 'file'
}): Promise<void> {
  const item = { clientNonce: ulid(), content: '', reason: '', directType: payload.type, attachments: [payload.attachment], replyTo: replyTo.value }
  replyTo.value = null
  await submitComposerMessage(conversationId.value, item, false)
}

async function handleSticker(sticker: Sticker): Promise<void> {
  if (!sticker.url) return
  const id = conversationId.value
  const attachment: AttachmentRef = {
    id: sticker.attachmentId ?? sticker.id,
    kind: 'sticker',
    filename: `${sticker.id}.${sticker.kind === 'gif' ? 'gif' : 'png'}`,
    mime: sticker.kind === 'gif' ? 'image/gif' : 'image/png',
    size: 0,
    url: sticker.url,
  }
  const item: FailedComposerMessage = { clientNonce: ulid(), content: '', reason: '', directType: 'sticker', attachments: [attachment], stickerId: sticker.id, replyTo: replyTo.value }
  replyTo.value = null
  await submitComposerMessage(id, item, false)
}

function handleContext(payload: { id: string; x: number; y: number }): void {
  const target = allMessages.value.find((m) => m.id === payload.id)
  if (!target) return
  contextMenu.value = { message: target, x: payload.x, y: payload.y }
}

function openTurnMemory(message: Message): void {
  void router.push({
    name: 'conversation-settings',
    params: { conversationId: message.conversationId },
    query: { memoryFor: message.id },
  })
}

async function loadOlder(): Promise<void> {
  await messages.loadOlder(conversationId.value)
}

/** 引用块指向较早的消息：把那段上下文补进内存，列表会自行滚动并高亮 */
async function handleLoadAround(messageId: string): Promise<void> {
  await messages.loadAround(conversationId.value, messageId).catch(() => undefined)
}

async function handleVisibleLast(seq: number): Promise<void> {
  if (!seq) return
  await conversations.markRead(conversationId.value, seq)
}

function handleReply(messageId: string): void {
  replyTo.value = allMessages.value.find((m) => m.id === messageId) ?? null
  editing.value = null
}

function mayEditMessage(message: Message): boolean {
  return canEditMessage(message, auth.user?.id, isAi.value, new Set(ai.personas.filter((p) => p.ownerId === auth.user?.id).map((p) => p.id)))
}

function handleEdit(messageId: string): void {
  editing.value = allMessages.value.find((m) => m.id === messageId) ?? null
  replyTo.value = null
}

async function handleRecall(messageId: string): Promise<void> {
  await messages.recall(messageId)
}

async function handlePin(messageId: string): Promise<void> {
  const target = allMessages.value.find((m) => m.id === messageId)
  const next = !target?.pinnedAt
  await messages.pin(messageId, next)
  // 置顶列表跟着就地增删，不必为一次点击再拉一遍接口
  if (next) {
    const updated = allMessages.value.find((m) => m.id === messageId)
    if (updated && !pinnedMessages.value.some((m) => m.id === messageId)) {
      pinnedMessages.value = [updated, ...pinnedMessages.value]
    }
  } else {
    pinnedMessages.value = pinnedMessages.value.filter((m) => m.id !== messageId)
  }
}

function goBack(): void {
  // replace 掉会话记录，安卓返回键不会又退回同一个会话
  void router.replace('/')
}

function mentionFromMobile(userId: string, name: string): void {
  closeMobileMembers()
  messageInput.value?.insertMention(userId, name)
}

/* --------------------------- 拖拽上传附件 --------------------------- */

/** enter/leave 在子元素间移动时会成对触发，用计数抵消，>0 即悬停在聊天区内 */
const dragDepth = ref(0)
const draggingFile = computed(() => dragDepth.value > 0)

/** 只接管文件拖拽，页面内拖文本仍走 textarea 原生插入 */
function dragHasFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files')
}

function onDragEnter(event: DragEvent): void {
  if (!dragHasFiles(event)) return
  event.preventDefault()
  dragDepth.value += 1
}

function onDragOver(event: DragEvent): void {
  if (!dragHasFiles(event)) return
  // dragover 不 preventDefault 浏览器就不允许 drop
  event.preventDefault()
}

function onDragLeave(): void {
  if (dragDepth.value > 0) dragDepth.value -= 1
}

function onDrop(event: DragEvent): void {
  if (!dragHasFiles(event)) return
  event.preventDefault()
  dragDepth.value = 0
  const files = Array.from(event.dataTransfer?.files ?? [])
  // 复用 MessageInput 的上传管线，AI 会话「仅图片」校验也一并生效
  if (files.length > 0) messageInput.value?.handleFiles(files)
}

/** 文件拖到聊天列之外（成员侧栏等）也不能让 WebView 直接把文件打开 */
function preventFileNavigation(event: DragEvent): void {
  if (dragHasFiles(event)) event.preventDefault()
}

window.addEventListener('dragover', preventFileNavigation)
window.addEventListener('drop', preventFileNavigation)
window.addEventListener('keydown', onSearchShortcut)

onBeforeUnmount(() => {
  // 预览开着直接关页时 watch 来不及摘监听，这里兜底
  window.removeEventListener('keydown', onPreviewKeydown)
  window.removeEventListener('keydown', onSearchShortcut)
  window.removeEventListener('dragover', preventFileNavigation)
  window.removeEventListener('drop', preventFileNavigation)
  window.clearTimeout(toastTimer)
  window.clearTimeout(previewCloseTimer)
  window.clearTimeout(mobileMembersTimer)
  // 直接退出会话页时 watch 不会再触发，补清最后一个会话的 typing 状态
  if (activeConversationId) typing.clear(activeConversationId)
})
</script>

<template>
  <div class="flex h-full min-h-0">
    <div
      class="relative flex min-w-0 flex-1 flex-col"
      @dragenter="onDragEnter"
      @dragover="onDragOver"
      @dragleave="onDragLeave"
      @drop="onDrop"
    >
      <template v-if="conversation">
        <Transition name="header-swap" mode="out-in">
          <MessageSelectionBar
            v-if="selectionMode"
            key="selection"
            :count="selectedIds.size"
            @cancel="exitSelectionMode"
            @delete="deleteSelectedMessages([...selectedIds])"
            @forward="openForward([...selectedIds])"
            @screenshot="openScreenshot([...selectedIds])"
          />
          <ChatHeader
            v-else
            key="chat"
          :conversation="conversation"
          :typing-names="typingNames"
          :ai-generating="aiGenerating"
          :generation-phase="generationPhase"
          :show-members="membersPanelActive"
          :chat-mode="chatMode"
          :backable="ui.isMobile"
          :world-enabled="!!worldId"
          :pinned-count="pinnedMessages.length"
          :search-open="searchOpen"
          @toggle-members="toggleMembers"
          @change-mode="changeChatMode"
          @open-world="openWorld"
          @open-pins="pinsOpen = true"
          @open-search="searchOpen = true"
          @open-settings="router.push(`/settings/conversation/${conversationId}`)"
          @back="goBack"
          />
        </Transition>

        <ConversationSearchPanel
          :open="searchOpen"
          :conversation-id="conversationId"
          @jump="onSearchJump"
          @close="searchOpen = false"
        />

        <MessageList
          ref="messageList"
          :messages="allMessages"
          :scene-actions="ordinarySceneActions"
          :conversation-id="conversationId"
          :loading="messagesLoading"
          :has-more-older="hasMoreOlder"
          :highlight-id="highlightId"
          :unread-after-seq="unreadAfterSeq"
          :streaming="aiStreamRow"
          :select-mode="selectionMode"
          :selected-ids="selectedIds"
          :can-edit-message="mayEditMessage"
          :last-reply-id="lastReplyId"
          :branch-info="branchInfo"
          :failed-reply-id="failedReply?.userMessageId"
          :reply-retry-disabled="retryingReply || turnBusy || auth.isOffline || aiGenerating"
          @retry-reply="handleRetryReply"
          @load-older="loadOlder"
          @load-around="handleLoadAround"
          @visible-last="handleVisibleLast"
          @reply="handleReply"
          @recall="handleRecall"
          @edit="handleEdit"
          @pin="handlePin"
          @context="handleContext"
          @preview="openPreview"
          @toggle-select="toggleSelect"
          @branch="switchBranch"
        >
          <template #top-overlay v-if="worldScene && !agentGuide">
            <WorldChatSceneStrip
              :key="conversationId"
              :scene="worldScene"
              :can-address="!composerDisabled && !editing && !selectionMode"
              :can-end-scene="isSceneMode && !!worldId"
              @address="messageInput?.insertActorMention($event)"
              @end-scene="endWorldScene"
            />
          </template>
          <template #reply-failure>
            <ErrorText v-if="failedReply" :error="failedReply.error" fallback="AI 回复失败" />
          </template>
        </MessageList>

        <div v-if="failedSubmissions.length" class="max-h-40 shrink-0 space-y-1.5 overflow-y-auto border-t border-line px-4 py-2" aria-live="polite">
          <div v-for="item in failedSubmissions" :key="item.clientNonce" class="ml-auto max-w-[min(90%,32rem)] rounded-xl border border-danger/30 bg-danger/5 px-3 py-2">
            <p v-if="item.content" class="line-clamp-3 whitespace-pre-wrap break-words text-sm text-text">{{ item.content }}</p>
            <p v-if="item.attachments?.length" class="text-xs text-muted">{{ item.attachments.length }} 个附件</p>
            <p class="mt-1 text-xs text-danger">发送失败 · <ErrorText :error="item.reason" /></p>
            <div class="mt-1 flex items-center justify-end gap-3">
              <button type="button" class="px-1 py-1.5 text-xs text-muted" :disabled="retryingNonce === item.clientNonce" @click="messages.dismissComposerFailure(conversationId, item.clientNonce)">移除</button>
              <button type="button" class="px-1 py-1.5 text-xs font-medium text-accent disabled:opacity-50" :disabled="turnBusy || aiGenerating || composerDisabled" @click="retrySubmission(item)">
                {{ retryingNonce === item.clientNonce ? '发送中…' : '重试发送' }}
              </button>
            </div>
          </div>
        </div>

        <p v-if="aiError" class="composer-bar-in border-t border-line bg-danger/10 px-4 py-2 text-[12px] text-danger">
          <ErrorText :error="aiError" />
        </p>

        <NenoGuide v-if="agentGuide" />

        <ReplySuggestions
          v-if="ui.roleplayEnabled && !agentGuide && (replySuggestions.length > 0 || suggestionLoading)"
          :suggestions="replySuggestions"
          :loading="suggestionLoading"
          @pick="handleSuggestionPick"
        />

        <MessageInput
          ref="messageInput"
          :conversation-id="conversationId"
          :reply-to="replyTo"
          :editing="editing"
          :placeholder="composerPlaceholder"
          :disabled="composerDisabled"
          :plain="agentGuide"
          :ai-mode="isAi && !agentGuide"
          :can-stop-generation="ai.canStopServerTurn(conversationId)"
          :stopping-generation="ai.stopPending[conversationId]"
          @stop-generation="handleStopGeneration"
          :mention-all-enabled="isGroup"
          :world-actors="worldActors"
          :model-candidates="slashModelCandidates"
          :scene-note-enabled="sceneNoteEnabled && !agentGuide"
          @send="handleSend"
          @command="handleCommand"
          @typing="typing.notifyTyping(conversationId)"
          @attachment="handleAttachment"
          @sticker="handleSticker"
          @cancel-reply="replyTo = null"
          @cancel-edit="editing = null"
        />

        <DebugInfoBar v-if="debugMode" :conversation-id="conversationId" />

        <!-- 拖拽文件悬停：全区提示，松手即上传 -->
        <Transition name="drag-veil">
          <div
            v-if="draggingFile"
            class="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-surface/85"
          >
            <div class="flex flex-col items-center gap-1.5 rounded-2xl bg-accent-soft px-10 py-8">
              <Icon name="paperclip" :size="26" class="text-accent" />
              <p class="text-[14px] font-medium text-accent">
                {{ isAi ? '松开发送图片' : '松开发送文件' }}
              </p>
              <p class="text-[12px] text-muted">
                {{ isAi ? 'AI 会话暂只支持图片' : '支持图片与文件，一次最多 9 个' }}
              </p>
            </div>
          </div>
        </Transition>
      </template>

      <div v-else class="grid flex-1 place-items-center">
        <p class="text-[13px] text-muted">正在打开会话…</p>
      </div>
    </div>

    <Transition name="panel-slide">
      <MemberSidebar
        v-if="conversation && isGroup && showMembers && !ui.isMobile"
        :groups="memberGroups"
        @open-profile="openMemberProfile"
        @mention="(userId: string, name: string) => messageInput?.insertMention(userId, name)"
      />
    </Transition>

    <!-- 手机端抽屉：成员，替代常驻侧栏 -->
    <Teleport to="body">
      <div
        v-if="ui.isMobile && mobileMembersOpen"
        class="fixed inset-0 z-40 flex justify-end bg-[var(--scrim)] transition-opacity duration-200"
        :class="mobileMembersClosing ? 'pointer-events-none opacity-0' : 'animate-fade-in'"
        @click.self="closeMobileMembers"
      >
        <MemberSidebar
          mobile
          class="h-full w-[82vw] max-w-[320px] shadow-xl transition-transform duration-200"
          :class="mobileMembersClosing ? 'pointer-events-none translate-x-full' : 'animate-sheet-side'"
          :groups="memberGroups"
          @open-profile="openMemberProfile"
          @mention="mentionFromMobile"
          @close="closeMobileMembers"
        />
      </div>

    </Teleport>

    <MessageContextMenu
      v-if="contextMenu && contextMenu.message.conversationId === conversationId"
      :message="contextMenu.message"
      :x="contextMenu.x"
      :y="contextMenu.y"
      :is-own="contextMenu.message.senderId === auth.user?.id"
      :can-pin="!contextMenu.message.deletedAt"
      :can-edit="mayEditMessage(contextMenu.message)"
      :can-regenerate="contextMenu.message.id === lastReplyId"
      :can-view-turn-memory="isAi && contextMenu.message.senderType === SenderType.Ai && !contextMenu.message.deletedAt"
      @close="contextMenu = null"
      @reply="handleReply(contextMenu!.message.id)"
      @edit="handleEdit(contextMenu!.message.id)"
      @pin="handlePin(contextMenu!.message.id)"
      @recall="handleRecall(contextMenu!.message.id)"
      @delete="deleteSelectedMessages([contextMenu!.message.id], true)"
      @copied="showToast('已复制', { icon: 'check', duration: 2500 })"
      @copy-failed="showToast('没复制成功')"
      @forward="openForward([contextMenu!.message.id])"
      @select="enterSelectionMode(contextMenu!.message.id)"
      @screenshot="openScreenshot([contextMenu!.message.id])"
      @regenerate="handleRegenerate(contextMenu!.message.id)"
      @turn-memory="openTurnMemory(contextMenu!.message)"
      @continue-writing="handleContinueWriting"
    />

    <ForwardDialog v-model:open="forwardOpen" :message-count="forwardMessageIds.length" :perform="performForward" />

    <PinnedMessagesPanel
      v-model:open="pinsOpen"
      :messages="pinnedMessages"
      :loading="pinsLoading"
      :sender-of="senderName"
      :avatar-of="senderAvatar"
      @jump="(id) => messageList?.jumpTo(id)"
      @unpin="onPinnedUnpin"
    />

    <MemberProfileDialog
      v-model:open="profileOpen"
      :member="profileTarget"
      @mention="(userId, name) => messageInput?.insertMention(userId, name)"
      @direct="directWith"
    />

    <ChatScreenshotSheet
      v-model:open="screenshotOpen"
      :conversation-name="conversationTitle"
      :messages="screenshotSource"
      :all-messages="allMessages"
      @saved="onScreenshotSaved"
    />

    <!-- 图片预览：同会话内的图片可以左右翻看 -->
    <Teleport to="body">
      <div
        v-if="previewUrl"
        ref="previewBackdrop"
        class="animate-fade-in fixed inset-0 z-40 grid place-items-center bg-[#0b0b0a]/70 p-6"
        :class="{ 'pointer-events-none': previewClosing }"
        @click="closePreview"
      >
        <img
          ref="previewImage"
          :src="previewUrl"
          :alt="previewLabel ? `图片预览 ${previewLabel}` : '图片预览'"
          class="max-h-[88vh] max-w-[92vw] rounded-lg object-contain"
          :style="zoomStyle"
          @click.stop
          @dblclick.stop="zoom.reset"
          @wheel="zoom.onWheel"
          @pointerdown="zoom.onPointerDown"
          @pointermove="zoom.onPointerMove"
          @pointerup="zoom.onPointerUp"
          @pointercancel="zoom.onPointerUp"
        />

        <button
          v-if="previewTotal > 1"
          type="button"
          class="absolute left-3 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25"
          aria-label="上一张图片"
          @click.stop="stepPreview(-1)"
        >
          <Icon name="chevronRight" :size="20" class="rotate-180" />
        </button>
        <button
          v-if="previewTotal > 1"
          type="button"
          class="absolute right-3 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25"
          aria-label="下一张图片"
          @click.stop="stepPreview(1)"
        >
          <Icon name="chevronRight" :size="20" />
        </button>

        <span
          v-if="previewLabel"
          class="pointer-events-none absolute bottom-5 left-1/2 -translate-x-1/2 rounded-full bg-white/15 px-2.5 py-0.5 text-[12px] tabular-nums text-white"
        >
          {{ previewLabel }}
        </span>

        <button
          type="button"
          class="absolute top-4 right-4 rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
          aria-label="关闭预览"
          @click="closePreview"
        >
          <Icon name="close" :size="18" />
        </button>
      </div>
    </Teleport>

    <Transition name="toast-pop">
      <div
        v-if="toast"
        class="fixed left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-1.5 whitespace-pre-line rounded-lg bg-[var(--toast-bg)] px-3 py-1.5 text-[12px] text-[var(--toast-text)]"
        :class="ui.isMobile ? 'bottom-[calc(5.5rem+var(--safe-bottom))]' : 'bottom-24'"
        role="status"
        aria-live="polite"
      >
        <Transition appear enter-active-class="transition-transform duration-150" enter-from-class="scale-50" enter-to-class="scale-100">
          <Icon v-if="toast.icon" :name="toast.icon" :size="12" class="text-[var(--toast-text)]" />
        </Transition>
        {{ toast.text }}
      </div>
    </Transition>
  </div>
</template>
