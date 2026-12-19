<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { AUTOSCROLL_THRESHOLD_PX, MESSAGE_GROUP_WINDOW_MS, type Message } from '@nenochat/shared'
import MessageItem from './MessageItem.vue'
import { fadeVisibleBranch } from './branch-fade'
import ThinkingAnimation from './ThinkingAnimation.vue'
import DecisionStrip from './DecisionStrip.vue'
import GenerationDebugRow from './GenerationDebugRow.vue'
import ImagePromptDebug from './ImagePromptDebug.vue'
import Skeleton from '@/components/ui/Skeleton.vue'
import Icon from '@/components/ui/Icon.vue'
import IconButton from '@/components/ui/IconButton.vue'
import { prefersReducedMotion } from '@/composables/motion'
import { createCurveScroller } from '@/composables/curve-scroll'
import { dayKey, dayLabel, useMessageDisplay } from '@/composables/message-display'
import { useAiStore } from '@/stores/ai'
import { useAuthStore } from '@/stores/auth'
import { useDebugStore } from '@/stores/debug'
import { useUiStore } from '@/stores/ui'
import { resolveFileUrl } from '@/api/http'
import { collapseAccidentalDuplicates } from '@/composables/message-merge'
import { useImageReveal } from '@/composables/image-reveal'
import GridReveal from './GridReveal.vue'

const props = defineProps<{
  messages: Message[]
  conversationId: string
  sceneActions?: boolean
  loading?: boolean
  hasMoreOlder?: boolean
  /** 正在流式生成的 generationId，用于显示光标 */
  streamingId?: string | null
  /** AI 生成中的占位行状态：pending 表示还没出字 */
  streaming?: { generationId: string; text: string; pending: boolean } | null
  /** 未读分隔线插入位置（该 seq 之后）；null 表示本次不画 */
  unreadAfterSeq?: number | null
  /** 从搜索结果跳转过来时要定位的消息 id */
  highlightId?: string | null
  /** 多选模式：行内显示勾选框，点击切换选中 */
  selectMode?: boolean
  /** 已选中的消息 id 集合 */
  selectedIds?: Set<string>
  canEditMessage?: (message: Message) => boolean
  /** 本会话最后一条 AI 回复的 id：分支切换器挂在它下面 */
  lastReplyId?: string | null
  failedReplyId?: string
  replyRetryDisabled?: boolean
  /** 候选回复数量与当前位置；不足两条时为 null */
  branchInfo?: { ids: string[]; index: number } | null
}>()

const emit = defineEmits<{
  (e: 'retry-reply'): void
  (e: 'load-older'): void
  (e: 'reply', id: string): void
  (e: 'recall', id: string): void
  (e: 'edit', id: string): void
  (e: 'pin', id: string): void
  (e: 'context', payload: { id: string; x: number; y: number }): void
  (e: 'preview', url: string, rect: DOMRect | null): void
  (e: 'visible-last', seq: number): void
  (e: 'toggle-select', id: string): void
  /** 引用块指向的消息不在已加载范围时，请求补拉上下文 */
  (e: 'load-around', id: string): void
  /** 切换同槽位的候选回复：-1 上一条，1 下一条 */
  (e: 'branch', delta: number): void
}>()

const scroller = ref<HTMLElement | null>(null)
const auth = useAuthStore()
const ai = useAiStore()
const debug = useDebugStore()
const ui = useUiStore()
const reveal = useImageReveal()
void reveal.ensureLoaded()

/** 等待动画按对方消息排版：气泡样式下对方头像关闭时不再保留头像列占位 */
const waitAvatarVisible = computed(
  () => ui.messageStyle !== 'qq' || ui.messageDisplay.otherAvatar,
)

/** 工具模式正在生成图像：在消息流里先显示网格等待动画 */
const imageGenerating = computed(
  () => Boolean(props.streaming) && ai.toolCategoryLive[props.conversationId] === 'image',
)

/** 本轮图像消息已到达时撤掉等待动画，避免与揭示中的图片重叠 */
const generatedImageArrived = computed(() => {
  const generationId = props.streaming?.generationId
  if (!generationId) return false
  return props.messages.some((m) => m.type === 'image' && m.aiGenerationId === generationId)
})

/**
 * 聊天背景：不动 DOM，直接在滚动容器上写双层背景——上层薄纱压住花图保证气泡外可读，
 * 下层背景图铺满。默认 attachment=scroll 让壁纸钉在可视区（微信式），不随消息滚动拉伸。
 */
const chatBgStyle = computed(() => {
  const absolute = resolveFileUrl(ui.chatBgUrl)
  if (!absolute) return undefined
  const scrim = 'color-mix(in srgb, var(--surface) 45%, transparent)'
  return {
    backgroundImage: `linear-gradient(${scrim}, ${scrim}), url("${absolute}")`,
    backgroundSize: 'cover',
    backgroundPosition: 'center',
  }
})

/** 发送者名称/头像/seed 与引用摘要：与聊天截图共用同一套解析 */
const { senderName, senderAvatar, senderSeed, replyViewOf } = useMessageDisplay(
  () => props.messages,
)

/** 调试模式开着才拉取/渲染决策与用量 */
const debugOn = computed(() => ai.globalSettings?.debugMode ?? false)

type Row =
  | { kind: 'day'; key: string; ts: number }
  | { kind: 'world-day'; key: string; label: string }
  | { kind: 'unread'; key: string }
  | {
      kind: 'message'
      key: string
      message: Message
      showHeader: boolean
      aiGroupStart?: boolean
      mentionMe: boolean
      /** 引用摘要与编辑权限在行构建时算好，滚动换窗口时保持引用不变 */
      reply: { id: string; senderName: string; preview: string } | null
      canEdit: boolean
    }
  | { kind: 'decision'; key: string; decision: import('@nenochat/shared').AiGroupDecision }
  | { kind: 'generation-debug'; key: string; generationId: string }
  | { kind: 'image-prompt'; key: string; prompt: string }
  | { kind: 'image-reveal-wait'; key: string }

/** 生成中占位行的固定 id，模板里用它区分临时行与真实消息 */
const STREAMING_MESSAGE_ID = '__ai_streaming__'

/** 生成中的占位消息：出字后跟着流式文本长，思考阶段由动画接管 */
const streamingMessage = computed<Message | null>(() => {
  const stream = props.streaming
  if (!stream) return null
  return {
    id: STREAMING_MESSAGE_ID,
    conversationId: props.conversationId,
    senderType: 'ai',
    type: 'text',
    content: stream.pending ? '' : stream.text,
    meta: { ai: { generationId: stream.generationId, index: Number.MAX_SAFE_INTEGER } },
    seq: (props.messages[props.messages.length - 1]?.seq ?? 0) + 1,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
})

/** 触发消息 id → 该消息后要插入的决策行 */
const decisionsByTrigger = computed(() => {
  const map = new Map<string, import('@nenochat/shared').AiGroupDecision[]>()
  if (!debugOn.value) return map
  for (const decision of debug.decisions[props.conversationId] ?? []) {
    if (decision.kind !== 'reply' || !decision.triggerMessageId) continue
    const list = map.get(decision.triggerMessageId) ?? []
    list.push(decision)
    map.set(decision.triggerMessageId, list)
  }
  // 决策按时间正序插在触发消息后面
  for (const list of map.values()) list.sort((a, b) => a.createdAt - b.createdAt)
  return map
})

/** 每轮调试信息：只在属于该轮的最后一条消息后插一条汇总行，不按分条重复 */
const generationDebugByLastId = computed(() => {
  const map = new Map<string, import('@nenochat/shared').AiGenerationDebug>()
  if (!debugOn.value) return map
  const messages = collapseAccidentalDuplicates(props.messages)
  const lastIdByGeneration = new Map<string, string>()
  for (const message of messages) {
    const gid = message.meta?.ai?.generationId ?? message.aiGenerationId
    if (gid) lastIdByGeneration.set(gid, message.id)
  }
  for (const [gid, lastId] of lastIdByGeneration) {
    const info = debug.generations[gid]
    if (info) map.set(lastId, info)
  }
  return map
})

/** 图片消息 id → 该轮生图提示词；同一轮多张图按出现顺序对应 imagePrompts */
const imagePromptById = computed(() => {
  const map = new Map<string, string>()
  if (!debugOn.value) return map
  const counters = new Map<string, number>()
  for (const message of collapseAccidentalDuplicates(props.messages)) {
    if (message.type !== 'image') continue
    const gid = message.meta?.ai?.generationId ?? message.aiGenerationId
    if (!gid) continue
    const prompts = debug.generations[gid]?.imagePrompts ?? []
    const index = counters.get(gid) ?? 0
    counters.set(gid, index + 1)
    if (prompts[index]) map.set(message.id, prompts[index]!)
  }
  return map
})

/** 连续同人、间隔小于 5 分钟、非引用消息 → 合并为一组，只显示一次头像 */
const historyRows = computed<Row[]>(() => {
  const output: Row[] = []
  /** 渲染层最后一道兜底：同一个 id 只画一次（上游合并逻辑出错也不该出现双份气泡） */
  let lastDay = ''
  let prev: Message | null = null
  /** 已出现过的 AI 生成 id：组首行显示连接器提示 */
  const seenGenerations = new Set<string>()
  /** 未读分隔线只插一次：锚点是进入会话时的已读位置 */
  const unreadAfter = props.unreadAfterSeq ?? null
  let unreadPlaced = unreadAfter === null

  for (const message of collapseAccidentalDuplicates(props.messages)) {

    const key = dayKey(message.createdAt)
    if (key !== lastDay) {
      output.push({ kind: 'day', key: `day-${key}`, ts: message.createdAt })
      lastDay = key
      prev = null
    }

    const currentWorld = message.meta?.worldTime
    if (currentWorld?.boundary) {
      output.push({ kind: 'world-day', key: `world-${message.id}`, label:
        `${currentWorld.boundary === 'jump' ? '世界时间调整' : '世界日期'} · ${currentWorld.dayKey} ${currentWorld.hhmm}` })
      prev = null
    }

    // 第一条晚于进入时会话已读位置的消息之前画线，之后不再画
    if (!unreadPlaced && message.seq > unreadAfter!) {
      output.push({ kind: 'unread', key: 'unread-divider' })
      unreadPlaced = true
    }

    /*
     * 分组要连发送者身份一起比：AI 角色、世界人物、系统旁白都没有 senderId，
     * 只比 senderId 会把「周叔」和「小禾」并成同一个人，
     * 于是第二个人起就不显示名字，最后混成一条「未知用户」。
     */
    const sameActor = (prev?.meta?.actor?.id ?? null) === (message.meta?.actor?.id ?? null)
    const sameExternalSender = (prev?.meta?.im?.senderId ?? null) === (message.meta?.im?.senderId ?? null)
      && (prev?.meta?.im?.connectionId ?? null) === (message.meta?.im?.connectionId ?? null)
    const sameSender =
      prev !== null && prev.senderType === message.senderType && prev.senderId === message.senderId && sameActor && sameExternalSender
    const withinWindow = prev !== null && message.createdAt - prev.createdAt < MESSAGE_GROUP_WINDOW_MS
    // 旁白不参与分组：老消息的 type 还是 text，按 senderType 一起排掉
    const grouped =
      sameSender &&
      withinWindow &&
      !message.replyToId &&
      message.type !== 'system' &&
      message.senderType !== 'system'

    const mentionMe = Boolean(
      message.meta?.mentions?.includes(auth.user?.id ?? '') || message.meta?.mentionAll,
    )

    const gid = message.aiGenerationId
    const aiGroupStart = Boolean(gid && !seenGenerations.has(gid))
    if (gid && aiGroupStart) seenGenerations.add(gid)

    output.push({
      kind: 'message',
      key: rowIdentity(message),
      message,
      showHeader: !grouped,
      aiGroupStart,
      mentionMe,
      reply: message.replyToId ? replyViewOf(message) : null,
      canEdit: props.canEditMessage?.(message) ?? false,
    })
    prev = message

    // 图片调试行紧跟图片下方：这张图真正使用的生图提示词
    const imagePrompt = imagePromptById.value.get(message.id)
    if (imagePrompt) output.push({ kind: 'image-prompt', key: `imgprompt-${message.id}`, prompt: imagePrompt })

    // 调试行紧跟触发消息：谁考虑过接话、谁为什么沉默
    for (const decision of decisionsByTrigger.value.get(message.id) ?? []) {
      output.push({ kind: 'decision', key: `dec-${decision.id}`, decision })
    }

    // 整轮汇总调试行：挂在该轮最后一条消息之后，一轮只显示一条
    const generationDebug = generationDebugByLastId.value.get(message.id)
    if (generationDebug) {
      output.push({
        kind: 'generation-debug',
        key: `gendebug-${generationDebug.generationId}`,
        generationId: generationDebug.generationId,
      })
    }
  }

  return output
})

/** 完整行序列：稳定历史行 + 生成中的占位行；流式增量只影响尾巴，历史行对象保持原引用 */
const rows = computed<Row[]>(() => {
  const output = historyRows.value.slice()

  // 生成中的占位行挂在列表末尾；关闭思考动画时，出字前不显示任何占位
  const streamingRow = streamingMessage.value
  if (streamingRow && !(props.streaming?.pending && !ui.showThinkingAnimation)) {
    output.push({
      kind: 'message',
      key: STREAMING_MESSAGE_ID,
      message: streamingRow,
      showHeader: true,
      mentionMe: false,
      reply: null,
      canEdit: false,
    })
  }

  if (reveal.enabled.value && imageGenerating.value && !generatedImageArrived.value) {
    output.push({ kind: 'image-reveal-wait', key: 'image-reveal-wait' })
  }

  return output
})

/* --------------------------- 虚拟滚动 --------------------------- */

/**
 * 可变高度窗口化：只渲染视口 ± OVERSCAN 内的行。
 * 高度靠 ResizeObserver 实测缓存，未测量的行用估值，
 * 因此滚动条总量会随滚动逐步收敛到真实值。
 */
const ESTIMATE = {
  message: 56,
  day: 34,
  'world-day': 34,
  unread: 32,
  decision: 22,
  'generation-debug': 22,
  'image-prompt': 22,
  'image-reveal-wait': 240,
}
const OVERSCAN_PX = 600

const heights = ref<Record<string, number>>({})
const viewportHeight = ref(0)
/** 当前渲染窗口 [start, end)：只有真正需要换行时更新，滚动像素本身不进响应式 */
const renderRange = ref({ start: 0, end: 0 })
/** 滚动位置只记普通变量，避免每帧滚动都触发整棵虚拟列表重渲染 */
let scrollPos = 0
const highlighted = ref<string | null>(null)
let highlightTimer = 0

/** 是否贴着底部；曲线滚动的中间帧也按贴底处理，避免被误判成翻历史 */
const stickBottom = ref(true)

/** 翻历史期间积累的「下方还有几条新消息」 */
const newBelow = ref(0)

/** 上一次看到的末条消息 id：用来区分「末尾追加」与「向上补历史」 */
let lastTailId: string | null = null

/**
 * 贴底曲线：自己插值，不用原生 behavior:'smooth'——那时长不可控，
 * 连续到达的新消息会各自重新起跑，看起来一顿一顿。
 */
const curve = createCurveScroller(() => scroller.value, {
  onSettle: () => {
    // 收尾时把高度测量的误差补平；用户已经翻走就不拉回来，差太小也不动
    const el = scroller.value
    if (!el || !isNearBottom()) return
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= 1) return
    el.scrollTop = el.scrollHeight
    scrollPos = el.scrollTop
  },
})

/**
 * 行身份：自己发的消息用 clientNonce 作稳定标识。
 * 乐观行转正时 id 会换成服务端 id，DOM 与入场动画都不该跟着重来一遍。
 */
function rowIdentity(message: Message): string {
  if (message.clientNonce && message.senderId && message.senderId === auth.user?.id) {
    return `own:${message.clientNonce}`
  }
  return message.id
}

/** 刚追加的消息行：只给它们放入场动画，滚动回来重新挂载时不重播 */
const freshKeys = ref<Set<string>>(new Set())
let freshTimer = 0

function markFresh(messages: Message[]): void {
  if (messages.length === 0) return
  freshKeys.value = new Set([...freshKeys.value, ...messages.map(rowIdentity)])
  window.clearTimeout(freshTimer)
  freshTimer = window.setTimeout(() => {
    freshKeys.value = new Set()
  }, 640)
}

function heightOf(row: Row): number {
  return heights.value[row.key] ?? ESTIMATE[row.kind]
}

const layout = computed(() => {
  const offsets: number[] = []
  let total = 0
  for (const row of rows.value) {
    offsets.push(total)
    total += heightOf(row)
  }
  return { offsets, total }
})

function lowerBound(values: number[], target: number): number {
  let lo = 0
  let hi = values.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (values[mid]! < target) lo = mid + 1
    else hi = mid
  }
  return lo
}

const rowIndexByKey = computed(() => {
  const map = new Map<string, number>()
  rows.value.forEach((row, index) => map.set(row.key, index))
  return map
})

function computeRange(): { start: number; end: number } {
  const list = rows.value
  if (list.length === 0) return { start: 0, end: 0 }

  const top = Math.max(0, scrollPos)
  const bottom = top + Math.max(viewportHeight.value, 400)
  const offsets = layout.value.offsets

  const start = Math.max(0, lowerBound(offsets, top - OVERSCAN_PX))
  const end = Math.min(list.length, lowerBound(offsets, bottom + OVERSCAN_PX) + 1)
  return { start, end: Math.max(end, start + 1) }
}

/** 只在实际可见区间变化时才改响应式窗口，命中缓存区间时不触发重渲染 */
function syncRange(): void {
  const next = computeRange()
  const current = renderRange.value
  if (next.start === current.start && next.end === current.end) return
  renderRange.value = next
}

function recordScroll(el: HTMLElement): void {
  scrollPos = el.scrollTop
  syncRange()
}

watch([() => rows.value, () => layout.value, viewportHeight], syncRange, {
  immediate: true,
  flush: 'pre',
})

const renderedRows = computed(() => {
  const { start, end } = renderRange.value
  return rows.value.slice(start, end)
})
const topSpacer = computed(() => layout.value.offsets[renderRange.value.start] ?? 0)
const bottomSpacer = computed(() => {
  const list = rows.value
  const { start, end } = renderRange.value
  if (list.length === 0 || end <= start) return 0
  const last = list[end - 1]
  if (!last) return 0
  return Math.max(
    0,
    layout.value.total - (layout.value.offsets[end - 1]! + heightOf(last)),
  )
})

/**
 * 行高测量：每个已挂载行交给 ResizeObserver 盯着，高度变了才回写缓存。
 * 回调里只收集尺寸，自增高度缓存与滚动补偿统一推迟到下一帧动画回调里应用。
 */
let rowObserver: ResizeObserver | null = null
const pendingRowHeights = new Map<string, number>()
let rowResizeRaf = 0

function onRowResize(entries: ResizeObserverEntry[]): void {
  for (const entry of entries) {
    const el = entry.target as HTMLElement
    const key = el.dataset.rowKey
    if (!key) continue
    const height = entry.borderBoxSize?.[0]?.blockSize ?? el.getBoundingClientRect().height
    if (!(height > 0)) continue
    pendingRowHeights.set(key, height)
  }
  if (pendingRowHeights.size === 0 || rowResizeRaf) return
  rowResizeRaf = requestAnimationFrame(flushRowResizes)
}

function flushRowResizes(): void {
  rowResizeRaf = 0
  if (pendingRowHeights.size === 0) return
  const measured = new Map(pendingRowHeights)
  pendingRowHeights.clear()

  const list = rows.value
  const indexByKey = rowIndexByKey.value
  const prevHeights = heights.value
  const oldOffsets = layout.value.offsets

  // 视口上方的行变高变矮会顶走视野，只补偿这部分的位移；视口内与下方自然撑开
  const leader = lowerBound(oldOffsets, scrollPos)
  const pivot = leader > 0 && oldOffsets[leader - 1]! < scrollPos ? leader - 1 : leader

  let next: Record<string, number> | null = null
  let compensate = 0

  for (const [key, height] of measured) {
    const index = indexByKey.get(key)
    if (index === undefined) continue
    const row = list[index]!
    const prev = prevHeights[key] ?? ESTIMATE[row.kind]
    if (Math.abs(prev - height) <= 0.5) continue
    if (!next) next = { ...prevHeights }
    next[key] = height
    if (index < pivot) compensate += height - prev
  }

  if (!next) return

  const el = scroller.value
  if (el && compensate !== 0 && !stickBottom.value && !curve.isActive()) {
    el.scrollTop += compensate
    scrollPos = el.scrollTop
  }
  heights.value = next
  syncRange()
}

if (typeof ResizeObserver !== 'undefined') {
  rowObserver = new ResizeObserver(onRowResize)
}

/** 行容器指令：挂载即纳入高度观察，卸载自动摘掉 */
const vObserveRow = {
  mounted(el: HTMLElement) {
    rowObserver?.observe(el)
  },
  unmounted(el: HTMLElement) {
    rowObserver?.unobserve(el)
  },
}

function isNearBottom(): boolean {
  const el = scroller.value
  if (!el) return true
  return el.scrollHeight - el.scrollTop - el.clientHeight < AUTOSCROLL_THRESHOLD_PX
}

function scrollToBottom(smooth = false): void {
  const el = scroller.value
  if (!el) return
  // 减少动效时曲线就是折磨，直接到位
  if (!smooth || prefersReducedMotion()) {
    curve.stop()
    el.scrollTop = el.scrollHeight
    recordScroll(el)
    return
  }
  curve.to(() => el.scrollHeight)
}

/** 内容自己在长高（流式出字、占位换行）：只挪落点，不重启曲线 */
function followBottom(): void {
  const el = scroller.value
  if (!el) return
  if (curve.isActive()) {
    curve.update(() => el.scrollHeight)
    return
  }
  el.scrollTop = el.scrollHeight
  recordScroll(el)
}

/** 用户主动滚动时立刻交还控制权 */
function cancelEasing(): void {
  curve.stop()
}

/** 总高度变化（窗口化行数增加）后仍然贴底 */
function pinToBottom(): void {
  // 曲线每帧自己重取落点，这里的硬跳会掐断它
  if (curve.isActive()) return
  const el = scroller.value
  if (!el) return
  el.scrollTop = el.scrollHeight
  recordScroll(el)
}

/**
 * 可视区高度变化（手机端键盘弹起、窗口缩放）：
 * 容器变矮时 scrollTop 不会自动补上差值，贴底状态下必须手动拉回底部，
 * 否则最新消息会被输入框挤出屏幕。
 */
let viewportObserver: ResizeObserver | null = null
let viewportResizeRaf = 0

function onViewportResize(): void {
  // 视口尺寸变化合并到下一帧再刷新渲染窗口
  if (viewportResizeRaf) return
  viewportResizeRaf = requestAnimationFrame(() => {
    viewportResizeRaf = 0
    const el = scroller.value
    if (!el) return
    const height = el.clientHeight
    const changed = Math.abs(height - viewportHeight.value) > 1
    viewportHeight.value = height
    syncRange()
    if (changed && stickBottom.value) requestAnimationFrame(pinToBottom)
  })
}

watch(
  () => layout.value.total,
  () => {
    if (stickBottom.value) requestAnimationFrame(pinToBottom)
  },
)

/** 跳到某条消息并短暂高亮；目标不在已加载范围时返回 false */
let completedHighlight: string | null = null

function focusMessage(id: string): boolean {
  const el = scroller.value
  const index = rows.value.findIndex((row) => row.kind === 'message' && row.message.id === id)
  if (!el || index === -1) return false

  if (props.highlightId === id) completedHighlight = id
  // 跳转是用户主动发起的，贴底曲线必须让位，否则下一帧就被它拽回去
  cancelEasing()
  stickBottom.value = false
  el.scrollTop = Math.max(0, layout.value.offsets[index]! - 80)
  recordScroll(el)
  window.clearTimeout(highlightTimer)
  highlighted.value = id
  highlightTimer = window.setTimeout(() => {
    if (highlighted.value === id) highlighted.value = null
  }, 2400)
  return true
}

const pendingJump = ref<string | null>(null)

/** 引用块点击：已在列表里直接跳，否则请求补拉上下文再跳 */
function jumpTo(id: string): void {
  if (focusMessage(id)) return
  pendingJump.value = id
  emit('load-around', id)
}

/** 点悬浮按钮：平滑回到底部并清掉新消息计数 */
function backToBottom(): void {
  stickBottom.value = true
  newBelow.value = 0
  scrollToBottom(true)
}

/**
 * 发送消息后强制回到底部：即使正在翻历史也拉回来，平滑滚动。
 * 清掉待跳转/补偿/新消息计数，避免它们把刚滚到的位置又顶走。
 */
function scrollToBottomOnSend(): void {
  pendingJump.value = null
  pendingAnchor = null
  stickBottom.value = true
  newBelow.value = 0
  scrollToBottom(true)
}

let lastScrollTop = 0
let lastVisibleSeq = 0
function onScroll(): void {
  const el = scroller.value
  if (!el) return

  const top = el.scrollTop
  // 曲线贴底单向向下，反向位移只可能来自用户，立刻放手
  if (curve.isActive() && top < lastScrollTop - 2) cancelEasing()
  lastScrollTop = top
  scrollPos = top

  const height = el.clientHeight
  if (Math.abs(height - viewportHeight.value) > 1) viewportHeight.value = height

  const near = isNearBottom() || curve.isActive()
  if (stickBottom.value !== near) stickBottom.value = near

  if (top < 80 && props.hasMoreOlder && !props.loading) {
    emit('load-older')
  }

  if (stickBottom.value && (!props.highlightId || completedHighlight === props.highlightId)) {
    newBelow.value = 0
    const last = props.messages[props.messages.length - 1]
    if (last && last.seq !== lastVisibleSeq) {
      lastVisibleSeq = last.seq
      emit('visible-last', last.seq)
    }
  }

  syncRange()
}

/** 更早的历史插入后，把滚动位置补偿回去，避免视野被顶走 */
let pendingAnchor: number | null = null

/** 接在上次末条之后新追加了几条；找不到旧末条（切会话/整段替换）时返回 0 */
function countAppended(prevTailId: string | null): number {
  if (!prevTailId) return 0
  const index = props.messages.findIndex((message) => message.id === prevTailId)
  if (index < 0) return 0
  return props.messages.length - index - 1
}

watch(
  () => props.messages.length,
  async (next, prev) => {
    const el = scroller.value
    const added = next - (prev ?? 0)

    const appended = countAppended(lastTailId)
    lastTailId = props.messages[props.messages.length - 1]?.id ?? null

    // 末尾追加且用户没贴底：只累加提醒，别把视野拽走
    if (appended > 0 && !stickBottom.value && !pendingJump.value) {
      newBelow.value += appended
    }

    // 不在底部时新增消息只可能是向上翻历史，需要补偿滚动位置
    if (el && added > 0 && !stickBottom.value) pendingAnchor = el.scrollHeight

    const wasStick = stickBottom.value

    // 贴底时新到的消息是能感知到的「到达」，给一段入场；翻历史补进来的不播。
    // 空会话里自己发出的第一条也要弹一下，首次加载历史（非待发）跳过。
    // 流式气泡已经逐字演过的消息落库后不重播整行入场，只有整句一次到货才飞入。
    const appendedMessages = props.messages.slice(prev ?? 0)
    const enterable = appendedMessages.filter((message) => !ai.consumeStreamedMessage(message.id))
    const allowBatch =
      (prev ?? 0) > 0 ||
      (next === 1 && appendedMessages[0]?.localStatus === 'pending')
    if (added > 0 && allowBatch && wasStick && !pendingJump.value) {
      markFresh(enterable)
    }

    await nextTick()

    // 引用补拉回来后优先完成跳转，别被「保持位置」的补偿逻辑抢走滚动
    if (pendingJump.value) {
      const id = pendingJump.value
      pendingJump.value = null
      pendingAnchor = null
      focusMessage(id)
      return
    }

    if (el && pendingAnchor !== null) {
      el.scrollTop = el.scrollTop + (el.scrollHeight - pendingAnchor)
      pendingAnchor = null
      recordScroll(el)
      return
    }

    if (wasStick || (prev ?? 0) === 0) {
      // 首屏、切会话立刻到位；运行中的新消息一律走曲线
      scrollToBottom((prev ?? 0) > 0)
    }
  },
)

watch(
  () => props.messages[props.messages.length - 1]?.content,
  async () => {
    await nextTick()
    if (stickBottom.value) followBottom()
  },
)

/** 流式文本增长时跟随贴底，行高变化由 ResizeObserver 回写 */
watch(
  () => props.streaming?.text,
  async () => {
    await nextTick()
    if (stickBottom.value) followBottom()
  },
)

/** 从搜索结果跳进来：滚到目标消息并短暂高亮 */
watch(
  () => [props.highlightId, rows.value.length] as const,
  async ([id]) => {
    if (!id) {
      completedHighlight = null
      return
    }
    await nextTick()
    focusMessage(id)
  },
  { immediate: true },
)

/** 调试模式：为已加载的 AI 消息批量拉一次整轮调试信息 */
watch(
  () => [debugOn.value, props.messages] as const,
  () => {
    if (!debugOn.value) return
    const refIds = new Set<string>()
    for (const message of props.messages) {
      const refId = message.meta?.ai?.generationId ?? message.aiGenerationId
      if (refId) refIds.add(refId)
    }
    if (refIds.size > 0) {
      void debug.loadUsageByRefs([...refIds])
      void debug.loadGenerations([...refIds])
    }
  },
  { immediate: true },
)

/** 切换会话/频道时重置滚动与高度缓存，避免沿用上一个会话的位置 */
watch(
  () => props.conversationId,
  async () => {
    cancelEasing()
    heights.value = {}
    pendingRowHeights.clear()
    cancelAnimationFrame(rowResizeRaf)
    rowResizeRaf = 0
    stickBottom.value = true
    newBelow.value = 0
    lastTailId = null
    lastVisibleSeq = 0
    await nextTick()
    scrollToBottom(false)
  },
)

onMounted(() => {
  const el = scroller.value
  if (el) {
    viewportHeight.value = el.clientHeight
    // 键盘弹起、软键盘收起、窗口缩放都只会改容器的盒子尺寸，不会触发滚动
    viewportObserver = new ResizeObserver(onViewportResize)
    viewportObserver.observe(el)
  }
  void nextTick(() => {
    scrollToBottom()
  })
})

onBeforeUnmount(() => {
  viewportObserver?.disconnect()
  viewportObserver = null
  rowObserver?.disconnect()
  rowObserver = null
  pendingRowHeights.clear()
  cancelAnimationFrame(rowResizeRaf)
  rowResizeRaf = 0
  cancelAnimationFrame(viewportResizeRaf)
  viewportResizeRaf = 0
  curve.destroy()
  window.clearTimeout(highlightTimer)
  window.clearTimeout(freshTimer)
})

function fadeBranch(id: string): void {
  fadeVisibleBranch(scroller.value, id, prefersReducedMotion())
}

/* 子组件回调统一用命名函数：滚动换窗口重渲染父模板时同理，事件 prop 引用不变才不会拖着每行一起更新 */
function onReply(id: string): void {
  emit('reply', id)
}
function onRecall(id: string): void {
  emit('recall', id)
}
function onEdit(id: string): void {
  emit('edit', id)
}
function onPin(id: string): void {
  emit('pin', id)
}
function onContext(payload: { id: string; x: number; y: number }): void {
  emit('context', payload)
}
function onPreview(url: string, rect: DOMRect | null): void {
  emit('preview', url, rect)
}
function onToggleSelect(id: string): void {
  emit('toggle-select', id)
}
function onBranchPrev(): void {
  emit('branch', -1)
}
function onBranchNext(): void {
  emit('branch', 1)
}

defineExpose({ scrollToBottom, scrollToBottomOnSend, jumpTo, fadeBranch })
</script>

<template>
  <div class="relative flex min-h-0 flex-1 flex-col">
    <slot name="top-overlay" />
    <div
      ref="scroller"
      class="scroll-area relative min-h-0 flex-1 touch-pan-y px-0 pb-2"
      :class="$slots['top-overlay'] ? 'pt-12 sm:pt-8' : 'pt-2'"
      :style="chatBgStyle"
      @scroll.passive="onScroll"
      @wheel.passive="cancelEasing"
      @touchstart.passive="cancelEasing"
    >
    <!-- 阅读列：宽屏居中收窄，气泡百分比宽度才不会把一行拉成上千像素 -->
    <div class="mx-auto w-full max-w-[var(--chat-col)]">
      <div
        v-if="hasMoreOlder"
        class="mx-auto mb-2 w-fit rounded-full bg-surface-2 px-3 py-1 text-[11px] text-muted"
      >
        {{ loading ? '加载中…' : '上滑加载更多历史消息' }}
      </div>

      <!-- 首次加载：骨架屏占位，数据到了直接替换 -->
      <div v-if="loading && messages.length === 0" class="space-y-4 px-4 py-3" aria-hidden="true">
        <div v-for="index in 5" :key="index" class="flex gap-2.5">
          <Skeleton circle width="36px" height="36px" />
          <div class="min-w-0 flex-1 space-y-2 pt-0.5">
            <Skeleton :width="`${28 + (index % 3) * 10}%`" height="11px" />
            <Skeleton :width="`${52 + (index % 4) * 11}%`" height="12px" />
            <Skeleton v-if="index % 2 === 0" :width="`${26 + (index % 5) * 9}%`" height="12px" />
          </div>
        </div>
      </div>

      <!-- 上方留白：代表被窗口化裁掉的行 -->
      <div v-if="topSpacer > 0" :style="{ height: `${topSpacer}px` }" aria-hidden="true" />

      <div
        v-for="row in renderedRows"
        :key="row.key"
        v-observe-row
        :data-row-key="row.key"
        :data-message-id="row.kind === 'message' ? row.message.id : undefined"
        class="flow-root"
        :class="[
          row.kind === 'message' && highlighted === row.message.id
            ? 'msg-flash'
            : '',
          row.kind === 'message' && freshKeys.has(row.key)
            ? row.message.senderId === auth.user?.id
              ? 'msg-enter-send'
              : 'msg-enter-receive'
            : '',
        ]"
      >
        <div v-if="row.kind === 'day'" class="my-3 flex items-center gap-3 px-4">
          <span class="h-px flex-1 bg-line" />
          <span class="text-[11px] text-muted">{{ dayLabel(row.ts) }}</span>
          <span class="h-px flex-1 bg-line" />
        </div>

        <div v-else-if="row.kind === 'world-day'" class="my-3 flex items-center gap-3 px-4">
          <span class="h-px flex-1 bg-line" />
          <span class="text-[11px] text-muted">{{ row.label }}</span>
          <span class="h-px flex-1 bg-line" />
        </div>

        <!-- 未读起点：进入本轮会话前最后一次读到的位置 -->
        <div v-else-if="row.kind === 'unread'" class="my-2 flex items-center gap-3 px-4">
          <span class="h-px flex-1 bg-accent/40" />
          <span class="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] text-accent">
            以下为新消息
          </span>
          <span class="h-px flex-1 bg-accent/40" />
        </div>

        <DecisionStrip v-else-if="row.kind === 'decision'" :decision="row.decision" />

        <GenerationDebugRow
          v-else-if="row.kind === 'generation-debug'"
          :debug="debug.generations[row.generationId]!"
        />

        <ImagePromptDebug v-else-if="row.kind === 'image-prompt'" :prompt="row.prompt" />

        <!-- 生图等待动画：头像占位 + gap 与 AI 消息正文共用一条左基线，对方头像关闭时不保留占位 -->
        <div
          v-else-if="row.kind === 'image-reveal-wait'"
          class="my-2 flex justify-start gap-2.5 px-4"
        >
          <div v-if="waitAvatarVisible" class="w-9 shrink-0" aria-hidden="true" />
          <div class="w-full max-w-[240px]">
            <GridReveal caption="正在生成图像" :aspect="1" />
          </div>
        </div>

        <ThinkingAnimation
          v-else-if="row.message.id === STREAMING_MESSAGE_ID && streaming?.pending"
          :live-connector="ai.connectorLive[props.conversationId] ?? null"
          :live-tool="ai.toolLive[props.conversationId] ?? null"
          :variant="ui.thinkingAnimationStyle"
        />

        <MessageItem
          v-else
          :message="row.message"
          :scene-actions="sceneActions"
          :sender-name="senderName(row.message)"
          :sender-avatar="senderAvatar(row.message)"
          :sender-seed="senderSeed(row.message)"
          :is-own="row.message.senderId === auth.user?.id"
          :can-edit="row.canEdit"
          :show-header="row.showHeader"
          :mention-me="row.mentionMe"
          :pending="row.message.localStatus === 'pending'"
          :failed="row.message.localStatus === 'failed'"
          :streaming="
            row.message.id === STREAMING_MESSAGE_ID ||
            Boolean(streamingId && row.message.aiGenerationId === streamingId)
          "
          :thinking="row.message.id === STREAMING_MESSAGE_ID && Boolean(streaming?.pending)"
          :ephemeral="row.message.id === STREAMING_MESSAGE_ID"
          :ai-group-start="row.aiGroupStart"
          :live-connector="
            row.message.id === STREAMING_MESSAGE_ID
              ? (ai.connectorLive[props.conversationId] ?? null)
              : null
          "
          :live-tool="
            row.message.id === STREAMING_MESSAGE_ID
              ? (ai.toolLive[props.conversationId] ?? null)
              : null
          "
          :reply="row.reply"
          :select-mode="selectMode"
          :selected="Boolean(selectMode && selectedIds?.has(row.message.id))"
          @reply="onReply"
          @recall="onRecall"
          @edit="onEdit"
          @pin="onPin"
          @jump="jumpTo"
          @context="onContext"
          @preview="onPreview"
          @toggle-select="onToggleSelect"
        />

        <div
          v-if="!selectMode && row.kind === 'message' && row.message.id === failedReplyId"
          class="mx-4 mt-1 flex items-baseline justify-end gap-2 text-[12px] text-danger"
          role="status"
        >
          <slot name="reply-failure">AI 回复失败</slot>
          <button
            type="button"
            class="shrink-0 rounded px-1.5 py-1 font-medium text-accent hover:underline disabled:opacity-60"
            :disabled="replyRetryDisabled"
            @click="emit('retry-reply')"
          >
            重试 AI 回复
          </button>
        </div>

        <!-- 重生成留下了多条候选：N/M 就显示在这条回复下面 -->
        <div
          v-if="branchInfo && row.kind === 'message' && row.message.id === lastReplyId"
          class="mt-0.5 flex items-center gap-1 px-4 pl-[3.25rem]"
        >
          <IconButton
            icon="arrowLeft"
            label="上一条回复"
            :size="13"
            :disabled="branchInfo.index <= 0"
            class="disabled:opacity-35"
            @click="onBranchPrev"
          />
          <span class="min-w-8 text-center text-[11px] tabular-nums text-muted">
            {{ branchInfo.index + 1 }}/{{ branchInfo.ids.length }}
          </span>
          <IconButton
            icon="chevronRight"
            label="下一条回复"
            :size="13"
            :disabled="branchInfo.index >= branchInfo.ids.length - 1"
            class="disabled:opacity-35"
            @click="onBranchNext"
          />
        </div>
      </div>

      <!-- 下方留白 -->
      <div v-if="bottomSpacer > 0" :style="{ height: `${bottomSpacer}px` }" aria-hidden="true" />

      <div v-if="messages.length === 0 && !loading" class="grid place-items-center py-16">
        <p class="text-[13px] text-muted">还没有消息，说点什么吧</p>
      </div>
    </div>
    </div>

    <!-- 翻历史时新消息只在底部提示，不抢视野 -->
    <Transition name="float-pop">
      <button
        v-if="!stickBottom || newBelow > 0"
        type="button"
        class="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-line bg-raised/95 px-3 py-1.5 text-[12px] text-text shadow-lg backdrop-blur transition hover:bg-surface-2 active:scale-95"
        :aria-label="newBelow > 0 ? `${newBelow} 条新消息，点击回到底部` : '回到底部'"
        @click="backToBottom"
      >
        <Icon name="chevronDown" :size="15" />
        <span :key="newBelow" class="inline-block animate-rise-in">{{ newBelow > 0 ? `${newBelow} 条新消息` : '回到底部' }}</span>
      </button>
    </Transition>
  </div>
</template>
