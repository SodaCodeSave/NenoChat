<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Avatar from '@/components/ui/Avatar.vue'
import Icon from '@/components/ui/Icon.vue'
import IconButton from '@/components/ui/IconButton.vue'
import Button from '@/components/ui/form/Button.vue'
import SvgIcon from '@/components/ui/SvgIcon.vue'
import { MAX_UPLOAD_FILE_BYTES, type AttachmentRef, type Message, type Sticker } from '@nenochat/shared'
import { connectorApi } from '@/api/connectors'
import type { WorldMentionCandidate } from '@/api/world'
import { resolveWorldMentions, worldMentionTokens } from './world-mentions'
import { uploadFile } from '@/api/files'
import { getBaseUrl, resolveFileUrl } from '@/api/http'
import { useVoiceRecorder } from '@/composables/use-voice-recorder'
import { makeDraftKey, readDraft, writeDraft } from '@/composables/drafts'
import { blobToBase64 } from '@/platform/voice-recorder'
import { useAuthStore } from '@/stores/auth'
import { useVoiceStore } from '@/stores/voice'
import { useMembersStore } from '@/stores/members'
import { useStickersStore } from '@/stores/stickers'
import { useUiStore } from '@/stores/ui'
import {
  getSlashState,
  parseSlashCommand,
  type ModelCandidate,
  type SlashCommandPayload,
  type SlashSuggestion,
} from './slash-commands'

const props = defineProps<{
  conversationId: string
  replyTo?: Message | null
  editing?: Message | null
  disabled?: boolean
  canStopGeneration?: boolean
  stoppingGeneration?: boolean
  placeholder?: string
  /** AI 会话模式：附件先缓冲在输入框，随正文一起发送；仅支持图片 */
  aiMode?: boolean
  /** 群聊才显示「全体成员」提及项 */
  mentionAllEnabled?: boolean
  /** 纯输入模式：隐藏表情、附件、语音与发送快捷键提示，只留输入框与发送 */
  plain?: boolean
  /** World 里可 @ 的人物；非空时 AI 会话也能用 @ */
  worldActors?: WorldMentionCandidate[]
  /** /model 指令可补全的模型候选（供应商/模型名） */
  modelCandidates?: ModelCandidate[]
  sceneNoteEnabled?: boolean
}>()

/** 发送时从正文解析出的提及信息 */
export interface MentionSummary {
  userIds: string[]
  mentionAll: boolean
}

const emit = defineEmits<{
  (
    e: 'send',
    content: string,
    mentions?: MentionSummary,
    attachments?: AttachmentRef[],
    actorMentions?: string[],
    sceneNote?: string,
  ): void
  (e: 'typing'): void
  (e: 'stop-generation'): void
  (e: 'command', payload: SlashCommandPayload): void
  (e: 'cancel-reply'): void
  (e: 'cancel-edit'): void
  (e: 'attachment', payload: { attachment: AttachmentRef; type: 'image' | 'file' }): void
  (e: 'sticker', sticker: Sticker): void
}>()

const ui = useUiStore()
const auth = useAuthStore()
const draftKey = computed(() => props.plain ? '' : makeDraftKey(auth.draftOwner, props.conversationId))
const allowSceneNote = computed(() => props.sceneNoteEnabled && !props.plain && !props.editing)
const sceneNote = ref('')
const sceneNoteDraft = ref('')
const editingSceneNote = ref(false)
const sceneNoteInput = ref<HTMLTextAreaElement | null>(null)

function closeSceneNoteEditor(): void {
  editingSceneNote.value = false
  sceneNoteDraft.value = ''
}

function openSceneNoteEditor(): void {
  plusOpen.value = false
  sceneNoteDraft.value = sceneNote.value
  editingSceneNote.value = true
  void nextTick(() => sceneNoteInput.value?.focus())
}

function applySceneNote(): void {
  sceneNote.value = sceneNoteDraft.value.trim()
  closeSceneNoteEditor()
}

function consumeSceneNote(note: string): void {
  if (sceneNote.value === note) sceneNote.value = ''
}

watch([draftKey, () => props.sceneNoteEnabled], () => {
  sceneNote.value = ''
  closeSceneNoteEditor()
})
const stickers = useStickersStore()
const members = useMembersStore()
const voice = useVoiceStore()

const rootEl = ref<HTMLElement | null>(null)
const text = ref('')
const textarea = ref<HTMLTextAreaElement | null>(null)
const emojiOpen = ref(false)
const panelTab = ref<string>('emoji')
const fileInput = ref<HTMLInputElement | null>(null)
const uploading = ref<{ name: string; percent: number } | null>(null)
const uploadError = ref<unknown>(null)
interface UploadJob {
  id: number
  file: File
  status: 'queued' | 'uploading' | 'failed'
  error?: unknown
}
const uploadJobs = ref<UploadJob[]>([])
const failedUploads = computed(() => uploadJobs.value.filter((job) => job.status === 'failed'))
const hasActiveUploads = computed(() => uploadJobs.value.some((job) => job.status !== 'failed'))
const plusOpen = ref(false)
/** 语音识别进行中：转写还没回来时不让发送 */
const asrTranscribing = ref(false)
const sending = ref(false)
const sendError = ref<string | null>(null)
const failedText = ref('')
const failedMentions = ref<MentionSummary | null>(null)
const shaking = ref(false)
let shakeTimer = 0

const QUICK_EMOJI = [
  '😀', '😂', '🥹', '😊', '😍', '🤔', '😅', '😭',
  '😡', '🥳', '😴', '🤯', '👍', '👏', '🙏', '💪',
  '❤️', '🔥', '🎉', '✨', '🌙', '☕', '🍜', '🐱',
]

const canSend = computed(
  () =>
    (text.value.trim().length > 0 || pendingAttachments.value.length > 0) &&
    !props.disabled &&
    (!props.canStopGeneration || Boolean(props.editing)) &&
    !sending.value &&
    (!props.aiMode || Boolean(props.editing) || !hasActiveUploads.value) &&
    !sendError.value &&
    !asrTranscribing.value,
)

/** 胶囊样式只在正常聊天输入下启用，纯输入模式仍用经典布局 */
const capsule = computed(() => ui.inputStyle === 'capsule' && !props.plain)

/** 软键盘回车键：回车发送时显示"发送"，组合键发送时显示"换行" */
const enterKeyHint = computed(() => (ui.sendKey === 'enter' ? 'send' : 'enter'))

/** 提示文案跟发送方式与设备一起走，手机上不提物理键盘的 Shift / Ctrl */
const inputPlaceholder = computed(() => {
  if (props.placeholder) return props.placeholder
  if (ui.isMobile) {
    return ui.sendKey === 'enter' ? '输入消息，回车发送' : '输入消息，点发送按钮发送'
  }
  return ui.sendKey === 'enter'
    ? '输入消息，Enter 发送，Shift+Enter 换行'
    : '输入消息，Ctrl+Enter 发送，Enter 换行'
})

const activePack = computed(
  () => stickers.packs.find((entry) => entry.pack.id === panelTab.value) ?? null,
)

function autoGrow(): void {
  const el = textarea.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 168)}px`
}

/** 双击发送按钮 / 连按两次 Enter 时挡住第二次，避免一条内容发两遍 */
let lastSubmitAt = 0

/* --------------------------- @ 提及 --------------------------- */

interface MentionCandidate {
  /** null 表示「全体成员」 */
  userId: string | null
  name: string
  avatarUrl?: string | null
  seed?: string
  /** World 人物：有值时这条候选是场景里的人，不是群成员 */
  actorId?: string
  role?: string
}

const mentionOpen = ref(false)
const mentionIndex = ref(0)
/** '@' 在正文中的起始位置，-1 表示未在输入提及 */
const mentionStart = ref(-1)
const mentionQuery = ref('')
const mentionList = ref<HTMLElement | null>(null)
const explicitActorMentions = new Map<string, string>()
watch(draftKey, () => explicitActorMentions.clear(), { flush: 'sync' })
watch(text, (value) => {
  for (const name of explicitActorMentions.keys()) {
    if (!worldMentionTokens(value, [name]).length) explicitActorMentions.delete(name)
  }
})

const memberCandidates = computed<MentionCandidate[]>(() =>
  members
    .of(props.conversationId)
    .filter((m) => m.userId !== auth.user?.id)
    .map((m) => ({
      userId: m.userId,
      name: members.displayName(m),
      avatarUrl: m.user?.avatarUrl ?? null,
      seed: m.userId,
    })),
)

/**
 * AI 会话里的 @ 只针对世界人物，而且是「在场」的人：
 * 不在同一个地点的人提出去了也不会应答，先从候选里挡掉。
 */
const worldCandidates = computed<MentionCandidate[]>(() =>
  (props.worldActors ?? [])
    .filter((actor) => actor.present)
    .map((actor) => ({ userId: null, actorId: actor.actorId, name: actor.name, role: actor.role, seed: actor.actorId })),
)

const mentionCandidates = computed<MentionCandidate[]>(() => {
  const query = mentionQuery.value.toLowerCase()
  if (props.aiMode) {
    return worldCandidates.value.filter(
      (candidate) =>
        candidate.name.toLowerCase().includes(query) || (candidate.role ?? '').toLowerCase().includes(query),
    )
  }
  const matched = memberCandidates.value.filter((m) => m.name.toLowerCase().includes(query))
  if (props.mentionAllEnabled && '全体成员'.toLowerCase().includes(query)) {
    return [{ userId: null, name: '全体成员', avatarUrl: null, seed: 'all' }, ...matched]
  }
  return matched
})

/** 根据光标位置判断是否正在输入 @ 提及，是则打开候选弹窗 */
function updateMention(): void {
  const el = textarea.value
  if (!el || props.disabled) {
    closeMention()
    return
  }
  // AI 会话没有世界人物时 @ 无事可做
  if (props.aiMode && worldCandidates.value.length === 0) {
    closeMention()
    return
  }
  const caret = el.selectionStart ?? text.value.length
  const match = /(?:^|\s)@([^\s@]*)$/.exec(text.value.slice(0, caret))
  if (!match) {
    closeMention()
    return
  }
  mentionStart.value = caret - match[1]!.length - 1
  mentionQuery.value = match[1]!
  if (mentionCandidates.value.length === 0) {
    closeMention()
    return
  }
  mentionOpen.value = true
  mentionIndex.value = 0
  closeSlash()
}

/* --------------------------- 斜杠指令补齐 --------------------------- */

const slashOpen = ref(false)
const slashKind = ref<'command' | 'model'>('command')
const slashItems = ref<SlashSuggestion[]>([])
const slashIndex = ref(0)
const slashList = ref<HTMLElement | null>(null)
let slashQuery = ''

function closeSlash(): void {
  slashOpen.value = false
  slashItems.value = []
  slashIndex.value = 0
  slashQuery = ''
}

function updateSlash(): void {
  if (!props.aiMode || props.editing || props.disabled || props.plain) {
    closeSlash()
    return
  }
  const state = getSlashState(text.value, props.modelCandidates ?? [])
  if (!state) {
    closeSlash()
    return
  }
  if (state.query !== slashQuery) slashIndex.value = 0
  slashQuery = state.query
  slashKind.value = state.kind
  slashItems.value = state.items
  slashOpen.value = true
  if (slashIndex.value >= state.items.length) slashIndex.value = 0
}

/** 把选中的指令或模型写进输入框；带参数的指令保留弹出继续补参数 */
function pickSlash(item: SlashSuggestion): void {
  if (!slashOpen.value) return
  text.value = item.insert
  slashOpen.value = false
  void nextTick(() => {
    const el = textarea.value
    if (!el) return
    el.focus()
    const caret = text.value.length
    el.setSelectionRange(caret, caret)
    autoGrow()
    updateSlash()
  })
}

watch(slashIndex, async () => {
  await nextTick()
  slashList.value?.querySelector('.slash-active')?.scrollIntoView({ block: 'nearest' })
})

watch(
  [text, () => props.aiMode, () => props.editing, () => props.disabled, () => props.plain, () => props.modelCandidates],
  () => updateSlash(),
)

function closeMention(): void {
  mentionOpen.value = false
  mentionIndex.value = 0
  mentionStart.value = -1
  mentionQuery.value = ''
}

/** 把选中的候选替换进正文，@xxx 变成一个完整提及 */
function pickMention(candidate: MentionCandidate): void {
  if (mentionStart.value < 0) return
  const start = mentionStart.value
  const end = start + 1 + mentionQuery.value.length
  if (candidate.actorId) explicitActorMentions.set(candidate.name, candidate.actorId)
  const insertion = `@${candidate.name} `
  text.value = text.value.slice(0, start) + insertion + text.value.slice(end)
  closeMention()
  void nextTick(() => {
    const el = textarea.value
    if (!el) return
    const caret = start + insertion.length
    el.focus()
    el.setSelectionRange(caret, caret)
    autoGrow()
  })
}

watch(mentionIndex, async () => {
  await nextTick()
  mentionList.value?.querySelector('.mention-active')?.scrollIntoView({ block: 'nearest' })
})

/** 成员侧栏点击成员时插入 @ 提及 */
function insertMention(_userId: string, displayName: string): void {
  const el = textarea.value
  const caret = el?.selectionStart ?? text.value.length
  const insertion = `@${displayName} `
  text.value = text.value.slice(0, caret) + insertion + text.value.slice(caret)
  void nextTick(() => {
    const target = textarea.value
    if (!target) return
    const next = caret + insertion.length
    target.focus()
    target.setSelectionRange(next, next)
    autoGrow()
  })
}

/** 场景条点选精确绑定人物 ID；不会自动发送，也不会覆盖已写的草稿。 */
function insertActorMention(person: WorldMentionCandidate): void {
  if (!props.aiMode || props.disabled || props.editing || props.plain || sending.value || !person.present) return
  if (!worldCandidates.value.some((candidate) => candidate.actorId === person.actorId)) return
  const separator = text.value && !/\s$/.test(text.value) ? ' ' : ''
  explicitActorMentions.set(person.name, person.actorId)
  text.value += `${separator}@${person.name} `
  closeMention()
  void nextTick(() => {
    const el = textarea.value
    if (!el) return
    el.focus()
    el.setSelectionRange(text.value.length, text.value.length)
    autoGrow()
  })
}

watch(worldCandidates, () => {
  if (textarea.value !== document.activeElement) return
  if (!mentionOpen.value || mentionCandidates.value.length === 0) updateMention()
  else mentionIndex.value = Math.min(mentionIndex.value, mentionCandidates.value.length - 1)
})

/** 拖拽投递的文件也走这条上传管线，与文件选择器、Ctrl+V 粘贴共用 */

/** 从正文解析 @ 提及：按显示名匹配成员，@全体成员 触发全体提醒 */
function collectMentions(): MentionSummary | null {
  if (props.aiMode) return null
  const list = members.of(props.conversationId)
  const userIds = new Set<string>()
  let mentionAll = false
  for (const match of text.value.matchAll(/(?:^|\s)@([^\s@]+)/g)) {
    const name = match[1]!
    if (props.mentionAllEnabled && '全体成员'.startsWith(name)) mentionAll = true
    const member = list.find((m) => {
      const displayName = members.displayName(m)
      return displayName === name || displayName.startsWith(name)
    })
    if (member) userIds.add(member.userId)
  }
  if (!mentionAll && userIds.size === 0) return null
  return { userIds: [...userIds], mentionAll }
}

/** 手打按完整名字识别；显式点选时使用确切 ID，不被同名 NPC 冒领。 */
function collectActorMentions(): string[] {
  if (!props.aiMode) return []
  return resolveWorldMentions(text.value, props.worldActors ?? [], explicitActorMentions)
}

function beginSend(): void {
  sending.value = true
  sendError.value = null
  shaking.value = false
  plusOpen.value = false
  void cancelAsr()
}

function dispatchSend(): void {
  const attachments = props.aiMode ? [...pendingAttachments.value] : undefined
  failedMentions.value = collectMentions()
  const actorMentions = collectActorMentions()
  emit(
    'send',
    text.value.trim(),
    failedMentions.value ?? undefined,
    attachments,
    actorMentions.length > 0 ? actorMentions : undefined,
    ...(allowSceneNote.value && sceneNote.value ? [sceneNote.value] as const : []),
  )
  // 正文已提交给会话，立刻清除已保存草稿，不能在重启时恢复未发送的尝试。
  if (!props.editing && !props.plain) {
    lastDraft = ''
    window.clearTimeout(draftTimer)
    writeDraft(activeDraftKey, '')
  }
  text.value = ''
  if (props.aiMode) pendingAttachments.value = []
  closeMention()
  void nextTick(autoGrow)
}

function submit(): void {
  if (!canSend.value) return
  const now = Date.now()
  if (now - lastSubmitAt < 300) return
  lastSubmitAt = now
  if (tryRunSlashCommand()) return
  beginSend()
  dispatchSend()
}

/** 以 / 开头的单行输入按指令处理：不进消息流，清空输入框后交给上层执行 */
function tryRunSlashCommand(): boolean {
  if (!props.aiMode || props.editing) return false
  const parsed = parseSlashCommand(text.value)
  if (!parsed) return false
  text.value = ''
  failedMentions.value = null
  closeMention()
  closeSlash()
  emit('command', parsed)
  void nextTick(autoGrow)
  return true
}

/** 发送失败后把正文交回输入框，并触发红框与左右摆动 */
function failSend(content: string, reason: string, attachments?: AttachmentRef[]): void {
  sending.value = false
  sendError.value = reason
  failedText.value = content
  text.value = content
  if (attachments?.length && props.aiMode) pendingAttachments.value = attachments
  shaking.value = true
  window.clearTimeout(shakeTimer)
  shakeTimer = window.setTimeout(() => {
    shaking.value = false
  }, 420)
  void nextTick(autoGrow)
}

function finishSend(): void {
  sending.value = false
}

function retrySend(): void {
  if (!sendError.value || sending.value || props.disabled || props.canStopGeneration) return
  if (props.aiMode && !props.editing && hasActiveUploads.value) return
  beginSend()
  dispatchSend()
}

/** 快捷回复：把候选填进输入框后立刻走与手动发送相同的提交路径 */
function sendText(content: string): void {
  const value = content.trim()
  if (!value || props.disabled || sending.value) return
  sendError.value = null
  failedMentions.value = null
  text.value = value
  void nextTick(() => {
    autoGrow()
    submit()
  })
}

defineExpose({ insertMention, handleFiles, failSend, finishSend, sendText, consumeSceneNote, insertActorMention })

function onKeydown(event: KeyboardEvent): void {
  // 中文输入法组词中的 Enter 是「选词」，不能当成发送
  if (event.isComposing || event.keyCode === 229) return

  // 指令补齐弹窗打开时，方向键 / Enter / Tab 先服务于补齐
  if (slashOpen.value && slashItems.value.length > 0) {
    const total = slashItems.value.length
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      const delta = event.key === 'ArrowUp' ? -1 : 1
      slashIndex.value = (slashIndex.value + delta + total) % total
      return
    }
    if (
      (event.key === 'Enter' || event.key === 'Tab') &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      event.preventDefault()
      pickSlash(slashItems.value[slashIndex.value]!)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      closeSlash()
      return
    }
  }

  // 完整敲出 /model 后按 Tab 补出空格，直接展开模型候选
  if (
    event.key === 'Tab' &&
    !event.shiftKey &&
    props.aiMode &&
    !props.editing &&
    text.value === '/model'
  ) {
    event.preventDefault()
    text.value = '/model '
    void nextTick(() => {
      const el = textarea.value
      if (!el) return
      el.focus()
      el.setSelectionRange(text.value.length, text.value.length)
      autoGrow()
    })
    return
  }

  // 提及弹窗打开时，方向键 / Enter / Tab 先服务于选人
  if (mentionOpen.value && mentionCandidates.value.length > 0) {
    const total = mentionCandidates.value.length
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      const delta = event.key === 'ArrowUp' ? -1 : 1
      mentionIndex.value = (mentionIndex.value + delta + total) % total
      return
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault()
      pickMention(mentionCandidates.value[mentionIndex.value]!)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      closeMention()
      return
    }
  }

  const sendWithEnter = ui.sendKey === 'enter'

  if (event.key === 'Enter') {
    if (sendError.value && (sendWithEnter ? !event.shiftKey : event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      retrySend()
      return
    }
    if (sendWithEnter && !event.shiftKey) {
      event.preventDefault()
      submit()
      return
    }
    if (!sendWithEnter && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      submit()
    }
  }

  if (event.key === 'Escape') {
    if (props.editing) emit('cancel-edit')
    else if (props.replyTo) emit('cancel-reply')
  }
}

function insertEmoji(emoji: string): void {
  text.value = `${text.value}${emoji}`
  emojiOpen.value = false
  void nextTick(() => {
    textarea.value?.focus()
    autoGrow()
  })
}

/* --------------------------- 表情包 --------------------------- */

/** 收起输入区上方的浮层：加号菜单与表情面板互斥 */
function closePopovers(): void {
  emojiOpen.value = false
  plusOpen.value = false
}

/** 点击输入区以外时收起浮层 */
function onDocumentPointerDown(event: PointerEvent): void {
  if (rootEl.value?.contains(event.target as Node)) return
  closePopovers()
  closeSlash()
}

function openPanel(): void {
  // 关闭扮演后没有表情包入口：迟到的调用（快捷键、旧界面）也一并挡掉
  if (!ui.roleplayEnabled) return
  plusOpen.value = false
  emojiOpen.value = !emojiOpen.value
  if (emojiOpen.value) {
    void stickers.load()
    if (panelTab.value !== 'emoji' && !activePack.value) panelTab.value = 'emoji'
  }
}

function sendSticker(sticker: Sticker): void {
  emojiOpen.value = false
  emit('sticker', sticker)
}

function togglePlusMenu(): void {
  emojiOpen.value = false
  plusOpen.value = !plusOpen.value
  if (plusOpen.value) void stickers.load()
}

function openAttachmentFromPlus(): void {
  plusOpen.value = false
  fileInput.value?.click()
}

function openEmojiFromPlus(): void {
  plusOpen.value = false
  openPanel()
}

/* --------------------------- 语音识别 --------------------------- */

const {
  state: recorderState,
  seconds: recorderSeconds,
  error: recorderError,
  start: recorderStart,
  stop: recorderStop,
  cancel: recorderCancel,
} = useVoiceRecorder()

/** 有没有可用的语音识别：语音服务没配、停用或关掉识别都隐藏麦克风 */
const asrReady = computed(() => voice.asrReady)
const asrError = ref<string | null>(null)

/** 胶囊发送键当前该显示哪个状态；一件都没命中就不占位 */
const capsuleAction = computed<'sending' | 'stop' | 'error' | 'recording' | 'send' | 'mic' | null>(() => {
  if (sending.value) return 'sending'
  if (props.canStopGeneration && !props.editing) return 'stop'
  if (sendError.value) return 'error'
  if (recorderState.value === 'recording' || asrTranscribing.value) return 'recording'
  if (canSend.value) return 'send'
  if (asrReady.value) return 'mic'
  return null
})

function formatRecordSeconds(total: number): string {
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  return minutes > 0 ? `${minutes}:${String(rest).padStart(2, '0')}` : `${rest}″`
}

/** 点麦克风开始收音；再点一次结束并转写，结果追加进输入框 */
async function toggleAsr(): Promise<void> {
  if (props.disabled || asrTranscribing.value) return
  if (recorderState.value === 'recording') {
    await finishAsr()
    return
  }
  if (recorderState.value === 'processing') return
  asrError.value = null
  await recorderStart()
}

async function finishAsr(): Promise<void> {
  const recording = await recorderStop()
  if (!recording) return
  asrTranscribing.value = true
  asrError.value = null
  try {
    const result = await connectorApi.transcribe({
      base64: await blobToBase64(recording.file),
      mime: recording.file.type || 'audio/wav',
    })
    const transcript = result.text.trim()
    if (!transcript) {
      asrError.value = '没有听清，再说一次试试'
      return
    }
    const current = text.value
    const needsSpace = current.length > 0 && !/\s$/.test(current)
    text.value = current ? `${current}${needsSpace ? ' ' : ''}${transcript}` : transcript
    void nextTick(() => {
      textarea.value?.focus()
      autoGrow()
    })
  } catch (e) {
    asrError.value = e instanceof Error ? e.message : '语音识别失败'
  } finally {
    asrTranscribing.value = false
  }
}

async function cancelAsr(): Promise<void> {
  asrError.value = null
  await recorderCancel()
}

/* --------------------------- 附件上传 --------------------------- */

/** AI 会话模式下先缓冲的图片，发送时随正文一起交出去 */
const pendingAttachments = ref<AttachmentRef[]>([])

function removePending(id: string): void {
  pendingAttachments.value = pendingAttachments.value.filter((a) => a.id !== id)
}

const MAX_COMPOSER_ATTACHMENTS = 9
let uploadId = 0
let activeUpload: { controller: AbortController } | null = null
let uploadScope = ''
const uploadDrafts = new Map<string, { jobs: UploadJob[]; attachments: AttachmentRef[] }>()

function currentUploadScope(): string {
  return JSON.stringify([props.conversationId, props.aiMode, auth.user?.id, getBaseUrl()])
}

function clearUploads(): void {
  const active = activeUpload
  activeUpload = null
  uploadScope = ''
  active?.controller.abort()
  uploadJobs.value = []
  pendingAttachments.value = []
  uploading.value = null
  uploadError.value = null
}

function removeUpload(id: number): void {
  uploadJobs.value = uploadJobs.value.filter((job) => job.id !== id || job.status !== 'failed')
}

function retryUpload(id: number): void {
  if (uploadScope !== currentUploadScope()) {
    clearUploads()
    return
  }
  const job = uploadJobs.value.find((item) => item.id === id)
  if (job?.status !== 'failed' || props.disabled) return
  job.status = 'queued'
  job.error = undefined
  void drainUploads()
}

async function drainUploads(): Promise<void> {
  if (activeUpload) return
  const active = { controller: new AbortController() }
  const scope = uploadScope
  const isCurrent = () => activeUpload === active && scope === currentUploadScope()
  activeUpload = active
  try {
    while (isCurrent()) {
      const job = uploadJobs.value.find((item) => item.status === 'queued')
      if (!job) break
      job.status = 'uploading'
      uploading.value = { name: job.file.name, percent: 0 }
      try {
        const attachment = await uploadFile(job.file, {
          kind: 'file',
          signal: active.controller.signal,
          onProgress: (percent) => {
            if (isCurrent() && uploading.value) uploading.value.percent = percent
          },
        })
        if (!isCurrent()) return
        const type = props.aiMode || attachment.mime.startsWith('image/') ? 'image' : 'file'
        const result: AttachmentRef = {
          id: attachment.id,
          kind: type,
          filename: attachment.filename,
          mime: attachment.mime,
          size: attachment.size,
          width: attachment.width,
          height: attachment.height,
          url: attachment.url,
          thumbUrl: attachment.thumbUrl,
        }
        uploadJobs.value = uploadJobs.value.filter((item) => item.id !== job.id)
        if (props.aiMode) pendingAttachments.value = [...pendingAttachments.value, result]
        else emit('attachment', { attachment: result, type })
      } catch (error) {
        if (!isCurrent()) return
        job.status = 'failed'
        job.error = error
      }
    }
  } finally {
    if (activeUpload === active) {
      if (!isCurrent()) clearUploads()
      else {
        activeUpload = null
        uploading.value = null
      }
    }
  }
}

async function handleFiles(files: File[]): Promise<void> {
  if (!files.length || props.plain || props.disabled) return
  const scope = currentUploadScope()
  if (uploadScope && uploadScope !== scope) clearUploads()
  uploadScope = scope
  const accepted = props.aiMode ? files.filter((file) => file.type.startsWith('image/')) : files
  const valid = accepted.filter((file) => file.size > 0 && file.size <= MAX_UPLOAD_FILE_BYTES)
  const available = Math.max(0, MAX_COMPOSER_ATTACHMENTS - pendingAttachments.value.length - uploadJobs.value.length)
  uploadError.value = !accepted.length
    ? 'AI 会话暂只支持发送图片'
    : valid.length !== accepted.length
      ? '不能上传空文件或超过 ' + MAX_UPLOAD_FILE_BYTES / 1048576 + ' MB 的文件'
      : valid.length > available
        ? '最多同时处理 9 个附件，请先发送或移除部分附件'
        : null
  uploadJobs.value.push(...valid.slice(0, available).map((file): UploadJob => ({
    id: ++uploadId, file: markRaw(file), status: 'queued',
  })))
  await drainUploads()
}

watch([() => props.conversationId, () => props.aiMode, () => auth.user?.id], () => {
  if (uploadScope) {
    const jobs = uploadJobs.value.map((job) => job.status === 'failed' ? job : {
      ...job, status: 'failed' as const, error: '上传已中断，请重试',
    })
    if (jobs.length || pendingAttachments.value.length) {
      uploadDrafts.set(uploadScope, { jobs, attachments: [...pendingAttachments.value] })
    } else uploadDrafts.delete(uploadScope)
  }
  clearUploads()
  const scope = currentUploadScope()
  const draft = uploadDrafts.get(scope)
  if (draft) {
    uploadDrafts.delete(scope)
    uploadScope = scope
    uploadJobs.value = draft.jobs
    pendingAttachments.value = draft.attachments
  }
}, { flush: 'sync' })

function onPickFiles(event: Event): void {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  void handleFiles(files)
}

/** 截图直接 Ctrl+V 粘贴就能发，不必先存文件 */
function onPaste(event: ClipboardEvent): void {
  const items = Array.from(event.clipboardData?.items ?? [])
  const files = items
    .filter((item) => item.kind === 'file')
    .map((item) => item.getAsFile())
    .filter((file): file is File => Boolean(file))

  if (files.length > 0) {
    event.preventDefault()
    void handleFiles(files)
  }
}

/** 最后一次非编辑态输入的内容：切会话时用它落盘，不受编辑态清空影响 */
let lastDraft = ''
let activeDraftKey = draftKey.value
/** 回填草稿或退出编辑态时置位：这段时间的 text 变化不算用户输入 */
let suppressDraft = false
let draftTimer = 0

function flushDraft(key: string): void {
  window.clearTimeout(draftTimer)
  writeDraft(key, lastDraft)
}

watch(
  () => props.editing,
  async (message) => {
    closeMention()
    closeSlash()
    if (message) {
      text.value = message.content
      await nextTick()
      textarea.value?.focus()
      autoGrow()
    } else {
      // 退出编辑态清空的是编辑内容，不该覆盖用户原本的草稿
      suppressDraft = true
      text.value = ''
      void nextTick(() => {
        suppressDraft = false
        autoGrow()
      })
    }
  },
)

watch(
  [() => props.conversationId, draftKey],
  ([, nextKey]) => {
    // 先按原账号落盘，再切换归属；账号切换也不能复用旧输入框文字。
    flushDraft(activeDraftKey)
    activeDraftKey = nextKey
    closeMention()
    closeSlash()
    plusOpen.value = false
    void cancelAsr()
    sending.value = false
    sendError.value = null
    shaking.value = false
    lastDraft = readDraft(activeDraftKey)
    suppressDraft = true
    text.value = lastDraft
    void nextTick(() => {
      suppressDraft = false
      autoGrow()
    })
  },
)

watch(
  () => ui.inputStyle,
  () => {
    plusOpen.value = false
    void cancelAsr()
  },
)

watch(text, (next) => {
  if (sendError.value && next !== failedText.value) {
    sendError.value = null
    failedMentions.value = null
  }
  if (next.length > 0 && !suppressDraft) emit('typing')
  // 编辑态的内容不进草稿：那是要改的消息，不是下一次要发的话
  if (suppressDraft || props.editing || !activeDraftKey) return
  // 失败时回填的原发送正文不是草稿；只有重新编辑后才按普通输入保存。
  if (sendError.value && next === failedText.value) return
  lastDraft = next
  window.clearTimeout(draftTimer)
  const key = activeDraftKey
  if (!next.trim()) {
    writeDraft(key, '')
    return
  }
  draftTimer = window.setTimeout(() => writeDraft(key, next), 400)
})

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown)
  void stickers.load()
  // 语音按钮的显隐取决于语音服务与识别开关，进页面时拉一次
  void voice.load()
  // 首次挂载不算「切会话」，草稿要在这里补一次
  if (!props.editing) {
    lastDraft = readDraft(activeDraftKey)
    if (lastDraft) {
      suppressDraft = true
      text.value = lastDraft
      void nextTick(() => {
        suppressDraft = false
        autoGrow()
      })
    }
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  clearUploads()
  window.clearTimeout(shakeTimer)
  flushDraft(activeDraftKey)
  void recorderCancel()
})
</script>

<template>
  <div
    ref="rootEl"
    class="mx-auto w-full max-w-[var(--chat-col)] px-3 pt-2"
    :class="ui.isMobile ? 'pb-[calc(0.75rem+var(--safe-bottom))]' : 'pb-3'"
  >
    <div v-if="allowSceneNote && editingSceneNote" class="mb-1.5 rounded-lg bg-surface-2 p-2 text-[12px]">
      <label class="block font-medium">
        场外说明
        <textarea
          ref="sceneNoteInput"
          v-model="sceneNoteDraft"
          class="mt-1 w-full resize-y rounded-md bg-surface p-2 text-text"
          maxlength="1000"
          rows="2"
          placeholder="例如：接下来放慢节奏，先让我回答。"
          @keydown.esc.stop.prevent="closeSceneNoteEditor"
        />
      </label>
      <div class="flex items-center justify-between gap-2">
        <span class="text-muted">只影响下一条消息的回复，不写入聊天记录或记忆。</span>
        <button type="button" class="px-2 py-1 text-muted" @click="closeSceneNoteEditor">取消</button>
        <button type="button" class="px-2 py-1 font-medium text-accent" :disabled="!sceneNoteDraft.trim()" @click="applySceneNote">添加</button>
      </div>
    </div>
    <div v-else-if="allowSceneNote && sceneNote" class="mb-1.5 flex items-center gap-2 rounded-lg bg-surface-2 px-2.5 py-1.5 text-[12px]">
      <button type="button" class="min-w-0 truncate text-left text-accent" :disabled="disabled" @click="openSceneNoteEditor">
        场外说明 · {{ sceneNote }}
      </button>
      <button type="button" class="shrink-0 text-muted" aria-label="移除场外说明" :disabled="disabled" @click="sceneNote = ''">
        <Icon name="close" :size="13" />
      </button>
    </div>
    <!-- 引用 / 编辑提示条 -->
    <div
      v-if="replyTo || editing"
      class="composer-bar-in mb-1.5 flex items-center gap-2 rounded-lg bg-surface-2 px-2.5 py-1.5 text-[12px]"
    >
      <Icon :name="editing ? 'edit' : 'reply'" :size="13" class="text-accent" />
      <span class="text-muted">{{ editing ? '正在编辑消息' : '正在回复' }}</span>
      <span class="min-w-0 flex-1 truncate text-text">
        {{ (editing ?? replyTo)?.content?.slice(0, 80) }}
      </span>
      <button
        type="button"
        class="text-muted hover:text-text"
        @click="editing ? emit('cancel-edit') : emit('cancel-reply')"
      >
        <Icon name="close" :size="13" />
      </button>
    </div>

    <!-- 上传进度 -->
    <div
      v-if="uploading"
      class="composer-bar-in mb-1.5 flex items-center gap-2 rounded-lg bg-surface-2 px-2.5 py-1.5"
    >
      <Icon name="paperclip" :size="13" class="text-accent" />
      <span class="min-w-0 flex-1 truncate text-[12px] text-text">{{ uploading.name }}</span>
      <span class="text-[11px] text-muted">{{ uploading.percent }}%</span>
      <div class="h-1 w-20 overflow-hidden rounded-full bg-surface-3">
        <div class="h-full bg-accent transition-all" :style="{ width: `${uploading.percent}%` }" />
      </div>
    </div>

    <p v-if="uploadError" class="mb-1.5 text-[12px] text-danger"><ErrorText :error="uploadError" /></p>
    <p v-else-if="recorderError || asrError" class="mb-1.5 text-[12px] text-danger">
      <ErrorText :error="recorderError || asrError" />
    </p>

    <ul v-if="failedUploads.length" class="mb-1.5 space-y-1" aria-label="上传失败的附件">
      <li
        v-for="job in failedUploads"
        :key="job.id"
        class="flex items-center gap-2 rounded-lg bg-danger/10 px-2.5 py-1.5 text-[12px]"
      >
        <div class="min-w-0 flex-1">
          <p class="truncate font-medium text-text" :title="job.file.name">{{ job.file.name }}</p>
          <ErrorText class="break-words text-danger" :error="job.error" fallback="上传失败" />
        </div>
        <button
          type="button"
          class="shrink-0 rounded px-2 py-1 font-medium text-accent hover:underline disabled:opacity-60"
          :aria-label="'重试上传 ' + job.file.name"
          :disabled="disabled"
          @click="retryUpload(job.id)"
        >
          重试上传
        </button>
        <IconButton icon="close" :label="'移除 ' + job.file.name" :size="13" @click="removeUpload(job.id)" />
      </li>
    </ul>

    <!-- 语音输入中：计时 + 取消/完成，盖在输入区上方 -->
    <div
      v-if="recorderState !== 'idle' || asrTranscribing"
      class="composer-bar-in mb-1.5 flex items-center gap-2 rounded-lg bg-accent/10 px-2.5 py-2"
    >
      <Icon name="mic" :size="14" class="animate-pulse text-accent" />
      <span class="text-[13px] tabular-nums text-text">{{ formatRecordSeconds(recorderSeconds) }}</span>
      <span class="min-w-0 flex-1 truncate text-[12px] text-muted">
        {{ asrTranscribing ? '正在识别…' : '正在听…（再点一次麦克风结束）' }}
      </span>
      <Button icon="close"
        size="sm"
        variant="ghost"
        :disabled="asrTranscribing"
        @click="cancelAsr"
      >
        取消
      </Button>
      <Button icon="check"
        size="sm"
        variant="primary"
        :loading="asrTranscribing"
        :disabled="recorderState === 'processing'"
        @click="finishAsr"
      >
        完成
      </Button>
    </div>

    <!-- AI 会话：待发送的图片，随正文一起发出 -->
    <TransitionGroup
      v-if="aiMode && pendingAttachments.length > 0"
      name="attach-pop"
      tag="div"
      class="mb-1.5 flex flex-wrap gap-1.5"
    >
      <div
        v-for="attachment in pendingAttachments"
        :key="attachment.id"
        class="group relative h-12 w-12"
      >
        <img
          :src="resolveFileUrl(attachment.thumbUrl ?? attachment.url) ?? attachment.url"
          :alt="attachment.filename"
          class="h-12 w-12 rounded-lg object-cover"
        />
        <button
          type="button"
          class="absolute -right-1.5 -top-1.5 hidden h-[18px] w-[18px] items-center justify-center rounded-full bg-surface-3 text-muted hover:text-danger group-hover:flex"
          @click="removePending(attachment.id)"
        >
          <Icon name="close" :size="10" />
        </button>
      </div>
    </TransitionGroup>

    <input
      ref="fileInput"
      type="file"
      multiple
      :accept="aiMode ? 'image/*' : undefined"
      class="hidden"
      @change="onPickFiles"
    />

    <div
      class="field-shell relative"
      :class="[
        capsule ? 'field-shell-capsule rounded-[22px]' : 'rounded-xl',
        shaking ? 'animate-shake' : '',
      ]"
      :data-invalid="sendError ? 'true' : undefined"
    >
      <div :class="capsule ? 'flex items-center gap-2 px-2 py-1.5' : ''">
        <button
          v-if="capsule"
          type="button"
          class="send-tap grid h-7 w-7 shrink-0 place-items-center rounded-full bg-surface-3 text-text transition-colors hover:bg-surface-2 disabled:opacity-50"
          :disabled="disabled"
          aria-label="更多输入选项"
            :aria-expanded="plusOpen"
            @click="togglePlusMenu"
          >
            <Icon name="plus" :size="14" />
        </button>

        <textarea
          ref="textarea"
          v-model="text"
          rows="1"
          :disabled="disabled || sending"
          :placeholder="inputPlaceholder"
          :enterkeyhint="enterKeyHint"
          class="max-h-[168px] resize-none bg-transparent leading-[1.55] outline-none placeholder:text-muted"
          :class="[
            ui.isMobile ? 'text-[15px]' : 'text-[13.5px]',
            capsule ? 'min-w-0 flex-1 px-0 py-1.5' : 'block w-full px-3 py-2.5',
          ]"
          @input="autoGrow(); updateMention(); updateSlash()"
          @click="updateMention(); updateSlash(); closePopovers()"
          @keydown="onKeydown"
          @paste="onPaste"
        />

        <template v-if="capsule">
          <!-- 状态切换时旧按钮旋出、新按钮弹入，叠在同一格里避免挤动输入框 -->
          <span v-if="capsuleAction" class="send-slot">
            <Transition name="send-morph">
              <button
                v-if="sending"
                type="button"
                class="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent text-accent-text"
                aria-label="发送中"
                disabled
              >
                <Icon name="refresh" :size="14" class="animate-spin" />
              </button>
              <button
                v-else-if="canStopGeneration && !editing"
                type="button"
                class="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent text-accent-text disabled:opacity-60"
                :aria-label="stoppingGeneration ? '正在停止生成' : '停止生成'"
                :title="stoppingGeneration ? '正在停止生成' : '停止生成'"
                :disabled="stoppingGeneration"
                @click="emit('stop-generation')"
              >
                <span class="size-2.5 rounded-sm bg-current" aria-hidden="true" />
              </button>
              <button
                v-else-if="sendError"
                type="button"
                class="send-tap grid h-7 w-7 shrink-0 place-items-center rounded-full bg-danger text-white transition-opacity hover:opacity-90"
                aria-label="重试发送"
                :title="sendError"
                @click="retrySend"
              >
                <Icon name="refresh" :size="14" />
              </button>
              <button
                v-else-if="recorderState === 'recording' || asrTranscribing"
                type="button"
                class="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent text-accent-text"
                :class="recorderState === 'recording' && !asrTranscribing ? 'rec-pulse' : ''"
                :aria-label="asrTranscribing ? '正在识别语音' : '结束语音输入'"
                :disabled="asrTranscribing"
                @click="toggleAsr"
              >
                <Icon v-if="asrTranscribing" name="refresh" :size="14" class="animate-spin" />
                <Icon v-else name="mic" :size="14" class="animate-pulse" />
              </button>
              <button
                v-else-if="canSend"
                type="button"
                class="send-tap grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent text-accent-text transition-opacity hover:opacity-90"
                aria-label="发送"
                @click="submit"
              >
                <Icon name="arrowUp" :size="14" />
              </button>
              <button
                v-else-if="asrReady"
                type="button"
                class="send-tap grid h-7 w-7 shrink-0 place-items-center rounded-full bg-surface-3 text-muted transition-colors hover:text-text"
                :disabled="disabled"
                aria-label="语音转文字"
                @click="toggleAsr"
              >
                <Icon name="mic" :size="14" />
              </button>
            </Transition>
          </span>
        </template>
      </div>

      <div v-if="!capsule" class="flex items-center gap-0.5 px-1.5 pb-1.5">
        <template v-if="!plain">
          <IconButton v-if="allowSceneNote" icon="plus" label="场外说明" :size="17" :disabled="disabled" @click="openSceneNoteEditor" />
          <IconButton v-if="ui.roleplayEnabled" icon="smile" label="表情" :size="17" @click="openPanel" />
          <IconButton
            icon="paperclip"
            :label="aiMode ? '发送图片（AI 可识别）' : '发送图片或文件'"
            :size="17"
            @click="fileInput?.click()"
          />
          <IconButton
            v-if="asrReady"
            icon="mic"
            :label="recorderState === 'recording' ? '结束并转写' : '语音转文字'"
            :size="17"
            :class="recorderState === 'recording' ? 'text-danger' : ''"
            @click="toggleAsr"
          />
          <span v-if="!ui.isMobile" class="ml-auto text-[11px] text-muted">
            {{ ui.sendKey === 'enter' ? 'Enter 发送' : 'Ctrl+Enter 发送' }}
          </span>
        </template>
        <button
          v-if="sending"
          type="button"
          class="flex items-center gap-1 rounded-lg px-2.5 text-[13px] font-medium text-accent-text"
          :class="ui.isMobile ? 'ml-auto h-9 px-3 text-[13px]' : 'ml-1 py-1'"
          disabled
        >
          <Icon name="refresh" :size="14" class="animate-spin" />
          发送中
        </button>
        <button
          v-else-if="canStopGeneration && !editing"
          type="button"
          class="flex items-center gap-1.5 rounded-lg bg-accent px-2.5 py-1 text-[13px] font-medium text-accent-text disabled:opacity-60"
          :class="ui.isMobile ? 'ml-auto h-9 px-3' : 'ml-1'"
          :disabled="stoppingGeneration"
          @click="emit('stop-generation')"
        >
          <span class="size-2.5 rounded-sm bg-current" aria-hidden="true" />
          {{ stoppingGeneration ? '正在停止…' : '停止生成' }}
        </button>
        <button
          v-else-if="sendError"
          type="button"
          class="send-tap flex items-center gap-1 rounded-lg bg-danger px-2.5 text-[13px] font-medium text-white transition-opacity hover:opacity-90"
          :class="ui.isMobile ? 'ml-auto h-9 px-3 text-[13px]' : 'ml-1 py-1'"
          :title="sendError"
          @click="retrySend"
        >
          <Icon name="refresh" :size="14" />
          重试
        </button>
        <button
          v-else
          type="button"
          class="flex items-center gap-1 rounded-lg px-2.5 text-[13px] font-medium transition-colors"
          :class="[
            ui.isMobile ? 'ml-auto h-9 px-3 text-[13px]' : 'ml-1 py-1',
            canSend
              ? 'send-tap bg-accent text-accent-text hover:opacity-90'
              : 'cursor-not-allowed bg-surface-3 text-muted',
          ]"
          :disabled="!canSend"
          @click="submit"
        >
          <Icon name="send" :size="14" />
          发送
        </button>
      </div>

      <!-- 加号菜单：附件与表情入口 -->
      <div
        v-if="capsule && plusOpen"
        class="pop-in absolute bottom-full left-2 mb-2 w-[152px] origin-bottom-left rounded-xl bg-surface p-1 shadow-[var(--shadow-soft)]"
      >
        <button
          type="button"
          class="send-tap flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-text transition-colors hover:bg-surface-2"
          @click="openAttachmentFromPlus"
        >
          <Icon name="paperclip" :size="15" class="text-muted" />
          附件
        </button>
        <button
          v-if="ui.roleplayEnabled"
          type="button"
          class="send-tap flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-text transition-colors hover:bg-surface-2"
          @click="openEmojiFromPlus"
        >
          <Icon name="smile" :size="15" class="text-muted" />
          表情 / 贴纸
        </button>
        <button
          v-if="allowSceneNote"
          type="button"
          class="send-tap flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-text transition-colors hover:bg-surface-2"
          @click="openSceneNoteEditor"
        >
          场外说明
        </button>
      </div>

      <!-- 斜杠指令补齐：↑↓ 选择，Enter/Tab 或左键补齐，Esc 关闭 -->
      <div
        v-if="slashOpen && slashItems.length > 0"
        class="pop-in absolute bottom-full left-2 mb-2 w-[min(340px,calc(100vw-2rem))] origin-bottom-left overflow-hidden rounded-xl bg-surface shadow-[var(--shadow-soft)]"
      >
        <p class="border-b border-line px-3 py-1.5 text-[11px] text-muted">
          {{ slashKind === 'model' ? '选择模型（供应商/模型名）' : '指令' }}
        </p>
        <div ref="slashList" class="scroll-area max-h-[240px] py-1">
          <button
            v-for="(item, index) in slashItems"
            :key="item.id"
            type="button"
            class="flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors"
            :class="index === slashIndex ? 'slash-active bg-surface-2' : 'hover:bg-surface-2'"
            @mouseenter="slashIndex = index"
            @mousedown.prevent="pickSlash(item)"
          >
            <span v-if="item.kind === 'model'" class="grid h-4 w-4 shrink-0 place-items-center">
              <SvgIcon v-if="item.icon" :source="item.icon" class="h-full w-full" />
              <Icon v-else name="sparkles" :size="13" />
            </span>
            <span class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span
                class="block w-full truncate text-[13px] text-text"
                :class="item.kind === 'model' ? 'font-mono text-[12px]' : ''"
              >
                {{ item.label }}
              </span>
              <span v-if="item.description" class="block w-full truncate text-[11px] text-muted">
                {{ item.description }}
              </span>
            </span>
          </button>
        </div>
      </div>

      <!-- @ 提及候选弹窗：↑↓ 选择，Enter/Tab 或左键确认，Esc 关闭 -->
      <div
        v-if="mentionOpen && mentionCandidates.length > 0"
        class="pop-in absolute bottom-full left-2 mb-2 w-[248px] origin-bottom-left overflow-hidden rounded-xl bg-surface shadow-[var(--shadow-soft)]"
      >
        <p class="border-b border-line px-3 py-1.5 text-xs text-muted">{{ aiMode ? '在场人物' : '提及成员' }}</p>
        <div ref="mentionList" class="scroll-area max-h-[220px] py-1">
          <button
            v-for="(candidate, index) in mentionCandidates"
            :key="candidate.actorId ?? candidate.userId ?? 'all'"
            type="button"
            class="flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors"
            :class="index === mentionIndex ? 'mention-active bg-surface-2' : 'hover:bg-surface-2'"
            @mouseenter="mentionIndex = index"
            @mousedown.prevent="pickMention(candidate)"
            @click="pickMention(candidate)"
          >
            <Avatar
              :name="candidate.name"
              :src="candidate.avatarUrl ?? null"
              :seed="candidate.seed ?? candidate.name"
              :size="22"
            />
            <span class="min-w-0 flex-1 truncate text-[13px] text-text">{{ candidate.name }}</span>
            <span v-if="candidate.actorId && candidate.role" class="max-w-[45%] truncate text-xs text-muted">{{ candidate.role }}</span>
            <span
              v-else-if="candidate.userId === null"
              class="rounded bg-accent-soft px-1 text-[10px] text-accent"
            >
              全体
            </span>
          </button>
        </div>
      </div>

      <!-- 表情 / 贴纸面板 -->
      <div
        v-if="emojiOpen"
        class="pop-in absolute bottom-full left-2 mb-2 max-h-[50vh] w-[min(320px,calc(100vw-1.5rem))] origin-bottom-left overflow-y-auto rounded-xl bg-surface shadow-[var(--shadow-soft)]"
      >
        <div class="flex items-center gap-1 overflow-x-auto border-b border-line px-2 py-1.5">
          <button
            type="button"
            class="press rounded-md px-2 py-0.5 text-[12px] transition-colors"
            :class="panelTab === 'emoji' ? 'bg-accent text-accent-text' : 'text-muted hover:bg-surface-2'"
            @click="panelTab = 'emoji'"
          >
            表情
          </button>
          <button
            v-for="entry in stickers.packs"
            :key="entry.pack.id"
            type="button"
            class="press max-w-[72px] truncate rounded-md px-2 py-0.5 text-[12px] transition-colors"
            :class="
              panelTab === entry.pack.id ? 'bg-accent text-accent-text' : 'text-muted hover:bg-surface-2'
            "
            @click="panelTab = entry.pack.id"
          >
            {{ entry.pack.name }}
          </button>
          <span v-if="stickers.loading" class="ml-auto text-[11px] text-muted">加载中…</span>
        </div>

        <div v-if="panelTab === 'emoji'" class="animate-rise-in grid grid-cols-8 gap-1 p-2">
          <button
            v-for="emoji in QUICK_EMOJI"
            :key="emoji"
            type="button"
            class="tile-tap grid h-8 w-8 place-items-center rounded-md text-lg hover:bg-surface-2"
            @click="insertEmoji(emoji)"
          >
            {{ emoji }}
          </button>
        </div>

        <div v-else class="animate-rise-in p-2">
          <div v-if="activePack && activePack.stickers.length > 0" class="grid grid-cols-4 gap-1.5">
            <button
              v-for="sticker in activePack.stickers"
              :key="sticker.id"
              type="button"
              class="tile-tap grid aspect-square place-items-center rounded-lg p-1 hover:bg-surface-2"
              :title="sticker.keywords.join('、')"
              @click="sendSticker(sticker)"
            >
              <img
                v-if="sticker.url"
                :src="resolveFileUrl(sticker.url) ?? ''"
                alt=""
                class="max-h-[52px] max-w-[52px] object-contain"
                loading="lazy"
              />
            </button>
          </div>
          <p v-else class="py-6 text-center text-[12px] text-muted">
            这个分组还没有表情<br />
            去「设置 → 表情包」上传
          </p>
        </div>
      </div>
    </div>
  </div>
</template>
