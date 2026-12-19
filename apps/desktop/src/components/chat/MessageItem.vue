<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  type ConnectorActionMeta,
  type Message,
  type MomentCard,
  SenderType,
  extractUrls,
  imPlatformName,
  parseMomentShare,
} from '@nenochat/shared'
import Avatar from '@/components/ui/Avatar.vue'
import Icon from '@/components/ui/Icon.vue'
import SvgIcon from '@/components/ui/SvgIcon.vue'
import MomentShareCard from '@/components/cards/MomentShareCard.vue'
import NenoActionCard from '@/components/ai/NenoActionCard.vue'
import LinkCard from './LinkCard.vue'
import LinkInline from './LinkInline.vue'
import { connectorPresetOf } from '@/config/connectors'
import { resolveFileUrl } from '@/api/http'
import { resolveAttachmentUrl } from '@/platform/file-cache'
import { formatMessageTime } from '@/composables/conversation'
import { useLongPress } from '@/composables/use-long-press'
import { useVoicePlayer } from '@/composables/use-voice-player'
import { renderMarkdown, codeOfCopyButton } from '@/composables/markdown'
import { sceneActionRanges } from '@/composables/scene-actions'
import { charDelays, graphemes, revealAppendedText, takeAppended } from '@/composables/stream-reveal'
import { useUiStore } from '@/stores/ui'
import { copyToClipboard } from '@/api/error-display'
import { useImageReveal } from '@/composables/image-reveal'
import GridReveal from './GridReveal.vue'
import WorldReceiptOptions from './WorldReceiptOptions.vue'

const props = defineProps<{
  message: Message
  senderName: string
  senderAvatar?: string | null
  senderSeed?: string
  isOwn: boolean
  canEdit?: boolean
  showHeader: boolean
  mentionMe?: boolean
  pending?: boolean
  failed?: boolean
  sceneActions?: boolean
  streaming?: boolean
  /** 是否为该次 AI 生成的第一条：连接器提示只在这里显示一次 */
  aiGroupStart?: boolean
  /** 生成中正在执行的连接器动作，用于占位气泡的实时提示 */
  liveConnector?: ConnectorActionMeta['kind'] | null
  /** 正在调用的 MCP / 技能工具（人类可读名），与 liveConnector 同一展示位 */
  liveTool?: string | null
  /** 生成中的占位行：还没出字时正文按灰字显示 */
  thinking?: boolean
  /** 生成中的临时占位：不出右键菜单与 hover 操作条 */
  ephemeral?: boolean
  /** 被引用消息的摘要：优先取快照，缺失时由列表从已加载消息解析 */
  reply?: { id: string; senderName: string; preview: string } | null
  /** 多选模式：点击整行切换选中，隐藏菜单与操作条 */
  selectMode?: boolean
  selected?: boolean
}>()

const emit = defineEmits<{
  (e: 'reply', id: string): void
  (e: 'recall', id: string): void
  (e: 'edit', id: string): void
  (e: 'pin', id: string): void
  (e: 'jump', id: string): void
  (e: 'context', payload: { id: string; x: number; y: number }): void
  (e: 'preview', url: string, rect: DOMRect | null): void
  (e: 'toggle-select', id: string): void
}>()

const deleted = computed(() => Boolean(props.message.deletedAt))

/**
 * 旁白：世界里的位置、交易这类变化不是谁说的话。
 * 老消息落库时 type 还是 text，所以 senderType=system 也要按旁白渲染——
 * 不然历史里那些「你到了便利店」还是挂在「未知用户」头上。
 */
const isNarration = computed(
  () => props.message.type === 'system' || props.message.senderType === 'system',
)

/** 系统与撤回消息不参与多选 */
const selectable = computed(() => !deleted.value && !isNarration.value)

/* ------------------------- 消息样式（Discord / QQ 气泡） ------------------------- */

const isQq = computed(() => ui.messageStyle === 'qq')
/** 自己的消息靠右排布：气泡样式下我方镜像对齐 */
const ownSide = computed(() => isQq.value && props.isOwn)

/** 当前发送方对应的气泡 / 头像 / ID 开关 */
const showBubbleSide = computed(() =>
  props.isOwn ? ui.messageDisplay.ownBubble : ui.messageDisplay.otherBubble,
)
const showAvatarSide = computed(() =>
  props.isOwn ? ui.messageDisplay.ownAvatar : ui.messageDisplay.otherAvatar,
)
const showIdSide = computed(() =>
  props.isOwn ? ui.messageDisplay.ownId : ui.messageDisplay.otherId,
)
/** 气泡只在气泡样式且该侧开关打开时生效 */
const bubbleEnabled = computed(() => isQq.value && showBubbleSide.value)
/** 头像列：Discord 风格恒显示，气泡样式按该侧头像开关 */
const showAvatar = computed(() => !isQq.value || showAvatarSide.value)
/** 头部信息：Discord 风格恒显示，气泡样式按该侧 ID 开关 */
const showIdentityHeader = computed(
  () => props.showHeader && (!isQq.value || showIdSide.value),
)

/** 包进气泡的内容：气泡样式下按该侧开关决定，贴纸/图片/文件/系统与撤回消息保持平铺 */
const momentShare = computed(() => parseMomentShare(props.message.content))
const momentCard = computed<MomentCard | null>(() => {
  const metaCard = props.message.meta?.momentCard ?? null
  const shared = momentShare.value
  if (!metaCard && !shared) return null
  const postId = metaCard?.postId ?? shared?.postId ?? ''
  if (!postId) return null
  return {
    postId,
    authorName: metaCard?.authorName || shared?.authorName || '用户',
    authorAvatarUrl: metaCard?.authorAvatarUrl ?? null,
    excerpt: metaCard?.excerpt || shared?.excerpt || '',
    coverUrl: metaCard?.coverUrl || shared?.coverUrl || null,
  }
})

/** 助手消息附带的客户端指令；空数组时不渲染卡片 */
const nenoActions = computed(() => props.message.meta?.actions ?? [])

/** 动态卡片自带版式，不再套气泡 */
const bubbleNeeded = computed(
  () =>
    bubbleEnabled.value &&
    props.message.type === 'text' &&
    !deleted.value &&
    !momentCard.value,
)

/** 引用块随自己的彩色气泡时需要换成白色系配色，避免白底上白字 */
const inOwnBubble = computed(() => bubbleNeeded.value && ownSide.value)

const bubbleClass = computed(() => {
  if (!bubbleNeeded.value) return ''
  return ownSide.value
    ? 'max-w-[78%] rounded-2xl rounded-tr-md bg-accent px-3 py-2'
    : 'max-w-[78%] rounded-2xl rounded-tl-md bg-surface-2 px-3 py-2'
})

/** 气泡风格（QQ / 简洁）下内容列改为纵向 flex，按发送方对齐；系统消息居中 */
const imStatusLabel = computed(() => {
  const source = props.message.meta?.im
  if (!source) return ''
  const statuses = { pending: '等待回复', sent: '回复已发送', failed: '回复失败', unknown: '发送结果未知', expired: '回复已超期' }
  const platform = imPlatformName(source.adapter)
  return source.direction === 'outbound' ? `${platform} · 已发送` : `来自 ${platform} · ${statuses[source.status]}`
})

const contentAlign = computed(() => {
  if (!isQq.value) return ''
  if (props.message.type === 'system') return 'flex flex-col items-center'
  return ownSide.value ? 'flex flex-col items-end' : 'flex flex-col items-start'
})

const sceneActionEnabled = computed(() =>
  !!props.sceneActions && !props.thinking && props.message.senderType === SenderType.Ai && props.message.type === 'text',
)
const actionRanges = computed(() => sceneActionEnabled.value ? sceneActionRanges(props.message.content) : [])

/** Partition visible slices using raw offsets; copying/editing still reads message.content. */
function visibleParts(text: string, start = 0, ranges = actionRanges.value) {
  const result: { text: string; action: boolean; offset: number }[] = []
  const end = start + text.length
  let cursor = start
  function push(from: number, to: number, action: boolean) {
    if (to > from) result.push({ text: text.slice(from - start, to - start), action, offset: from })
  }
  for (const range of ranges) {
    if (range.end <= start) continue
    if (range.start >= end) break
    push(cursor, range.start, false)
    push(Math.max(cursor, range.start + 1), Math.min(end, range.end - 1), true)
    cursor = Math.min(end, range.end)
  }
  push(cursor, end, false)
  return result
}

/** 把正文按 @提及 与链接切开，其余原样保留 */
function linkAndMentionParts(text: string) {
  const parts: Array<{ text: string; kind: 'text' | 'mention' | 'link' | 'action' }> = []
  const pattern = /(@[^\s@]+|https?:\/\/[^\s]+)/g
  let lastIndex = 0
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0
    if (index > lastIndex) parts.push({ text: text.slice(lastIndex, index), kind: 'text' })
    const token = match[0]
    parts.push({ text: token, kind: token.startsWith('@') ? 'mention' : 'link' })
    lastIndex = index + token.length
  }
  if (lastIndex < text.length) parts.push({ text: text.slice(lastIndex), kind: 'text' })
  return parts
}

const segments = computed(() => visibleParts(props.message.content).flatMap(({ text, action }) =>
  action ? [{ text, kind: 'action' as const }] : linkAndMentionParts(text),
))

/** AI / World NPC text uses the same Markdown setting; user messages stay plain. */
const useMarkdown = computed(
  () =>
    ui.aiMarkdown &&
    props.message.type === 'text' &&
    (props.message.senderType === SenderType.Ai || props.message.senderType === SenderType.Actor),
)

/** 流式期间渲染的 Markdown 文本：按节拍合并增量，避免每个字都整段重排与重新高亮 */
const markdownContent = ref(props.message.content)

/** 流式期间也实时渲染当前累积文本，让 Markdown 结构边出边成型 */
const renderedMarkdown = computed(() =>
  useMarkdown.value ? renderMarkdown(markdownContent.value, sceneActionEnabled.value) : '',
)

/**
 * Markdown 正文容器：v-html 每帧整段重写，v-for 的 key 用不上，
 * 出字动画只能等 DOM 落地后回头把尾部新增的字包起来。
 */
const markdownBody = ref<HTMLElement | null>(null)

const isImage = computed(() => props.message.type === 'image')
const isSticker = computed(() => props.message.type === 'sticker')

const revealSettings = useImageReveal()
void revealSettings.ensureLoaded()

/** AI 生成的图片用网格动画揭示，用户自己发的图保持原样 */
const useReveal = computed(
  () => revealSettings.enabled.value && isImage.value && Boolean(props.message.aiGenerationId),
)

function revealWidth(attachment: { width?: number | null; height?: number | null }): string {
  const aspect = attachment.width && attachment.height ? attachment.width / attachment.height : 1
  return `min(100%, ${Math.round(Math.min(300, 300 * aspect))}px)`
}

/**
 * 图片附言的气泡：图片本体保持平铺，随图发出的文字在气泡样式下包进气泡。
 * 纯图片没有附言时段落不渲染，自然也没有气泡。
 */
const imageCaptionBubbleClass = computed(() => {
  if (!bubbleEnabled.value || !isImage.value || deleted.value) return ''
  return ownSide.value
    ? 'max-w-[78%] rounded-2xl rounded-tr-md bg-accent px-3 py-2 text-accent-text'
    : 'max-w-[78%] rounded-2xl rounded-tl-md bg-surface-2 px-3 py-2 text-text'
})

/* --------------------------- 流式出字 --------------------------- */

/** 逐字渲染只在真正出字时开；思考中的占位行还是整段灰字 */
const charStream = computed(() => props.streaming && !props.thinking && !deleted.value)

/** 流式 Markdown 重排节拍：整篇重排加代码高亮随正文变长变贵，按固定间隔落地一帧 */
const MARKDOWN_RENDER_INTERVAL_MS = 60
let markdownTimer = 0
let markdownRenderedAt = 0

function flushMarkdown(next: string): void {
  markdownTimer = 0
  markdownRenderedAt = Date.now()
  markdownContent.value = next
}

watch(
  () => props.message.content,
  (next) => {
    if (!charStream.value) {
      if (markdownTimer) window.clearTimeout(markdownTimer)
      flushMarkdown(next)
      return
    }
    const elapsed = Date.now() - markdownRenderedAt
    if (elapsed >= MARKDOWN_RENDER_INTERVAL_MS) {
      if (markdownTimer) window.clearTimeout(markdownTimer)
      flushMarkdown(next)
      return
    }
    if (markdownTimer) window.clearTimeout(markdownTimer)
    markdownTimer = window.setTimeout(() => {
      flushMarkdown(props.message.content)
    }, MARKDOWN_RENDER_INTERVAL_MS - elapsed)
  },
  { immediate: true },
)

/** 出字结束立刻落最终全文，不把尾巴留在节拍里 */
watch(charStream, (streamingNow) => {
  if (streamingNow) return
  if (markdownTimer) {
    window.clearTimeout(markdownTimer)
    markdownTimer = 0
  }
  markdownContent.value = props.message.content
})

/**
 * 上一帧已有的字数：只有超出它的字才播入场动画，
 * 否则每次内容增长都会让整段重新晕开一遍。
 */
const settledLength = ref(0)
watch(
  () => props.message.content,
  (next, prev) => {
    // 内容被整体替换（重新生成、切会话）时不当作追加，全部重播
    settledLength.value = prev && next.startsWith(prev) ? prev.length : 0
  },
  { immediate: true },
)

/**
 * 把正文拆成「已经稳定」与「这一帧新出」两段，新出的字逐个成块。
 * 每个字一个 span，才能保证无论增量多大、来得多快，每个字都真的播一次动画。
 */
interface StreamPiece {
  /** 稳定的 key：已稳定段固定，逐字段按字在原文里的偏移，新增的字才会重新挂载 */
  key: string
  text: string
  /** 有值表示这一帧新出，值为它的错开延迟 */
  delay: string | null
}

/** 一次到货太多字就不再逐字铺开：上千个 span 的排版和动画都撑不住 */
const CHAR_SPLIT_LIMIT = 400

const streamPieces = computed<StreamPiece[]>(() => {
  const content = props.message.content
  const settled = Math.min(settledLength.value, content.length)
  const pieces: StreamPiece[] = []
  if (settled > 0) pieces.push({ key: 'settled', text: content.slice(0, settled), delay: null })

  const fresh = graphemes(content.slice(settled))
  if (fresh.length === 0) return pieces
  if (fresh.length > CHAR_SPLIT_LIMIT) {
    pieces.push({ key: 'burst', text: fresh.join(''), delay: null })
    return pieces
  }

  const delays = charDelays(fresh.length)
  let offset = settled
  for (const [index, unit] of fresh.entries()) {
    // 空白包 span 看不见，还把节点数翻倍，交给容器的 white-space 处理
    const animated = unit.trim() !== ''
    pieces.push({
      key: `c${offset}`,
      text: unit,
      delay: animated ? `${delays[index] ?? 0}ms` : null,
    })
    offset += unit.length
  }
  return pieces
})

const displayedStreamPieces = computed(() => {
  const ranges = actionRanges.value
  let offset = 0
  return streamPieces.value.flatMap((piece) => {
    const start = offset
    offset += piece.text.length
    if (!ranges.length) return [{ ...piece, action: false }]
    return visibleParts(piece.text, start, ranges).map(({ text, action, offset: rawOffset }, index) => ({
      ...piece,
      text,
      action,
      key: index === 0 ? piece.key : `${piece.key}:${rawOffset}`,
    }))
  })
})

/** 正文里的链接：每条都渲染卡片，失败时卡片组件自身降级为不显示 */
const linkUrls = computed(() => extractUrls(props.message.content))

/** 链接展示样式：card 正文后追加信息卡片，logo 正文里的链接直接替换为 LOGO + 标题 */
const linkLogo = computed(() => ui.linkDisplay === 'logo')

/** 命中本地缓存后用 blob URL 展示，离线也能看图；未命中时先用网络地址 */
const cachedUrls = ref<Record<string, string>>({})

watch(
  () => props.message.meta?.attachments,
  async (list, _previous, onCleanup) => {
    let cancelled = false
    onCleanup(() => { cancelled = true })
    cachedUrls.value = {}
    if (!list || list.length === 0) return
    const resolved = await Promise.all(
      list.map(async (attachment) => {
        try {
          // 图片列表仅解析真正的缩略图；没有缩略图时等用户打开预览再请求原图。
          const source = isImage.value
            ? (attachment.thumbUrl && attachment.thumbUrl !== attachment.url ? attachment.thumbUrl : null)
            : attachment.url
          if (!source) return null
          const url = await resolveAttachmentUrl(source, attachment.kind)
          return url ? ([attachment.id, url] as const) : null
        } catch {
          return null
        }
      }),
    )
    if (cancelled) return
    const next = Object.fromEntries(resolved.filter((item): item is readonly [string, string] => item !== null))
    if (Object.keys(next).length > 0) cachedUrls.value = { ...cachedUrls.value, ...next }
  },
  // 消息更新总是整体替换对象，不需要深比较；附件缓存命中与否只看引用
  { immediate: true },
)

const attachments = computed(() =>
  (props.message.meta?.attachments ?? []).map((attachment) => ({
    ...attachment,
    url: resolveFileUrl(attachment.url) ?? attachment.url,
    thumbUrl: resolveFileUrl(attachment.thumbUrl ?? attachment.url) ?? attachment.url,
    displayUrl: isImage.value
      ? (cachedUrls.value[attachment.id] ??
        (attachment.thumbUrl && attachment.thumbUrl !== attachment.url
          ? resolveFileUrl(attachment.thumbUrl) ?? attachment.thumbUrl
          : ''))
      : (cachedUrls.value[attachment.id] ?? resolveFileUrl(attachment.thumbUrl ?? attachment.url) ?? attachment.url),
  })),
)

/* --------------------------- 语音消息 --------------------------- */

const voicePlayer = useVoicePlayer()

const voiceAttachment = computed(() =>
  props.message.type === 'voice' ? (attachments.value[0] ?? null) : null,
)

const isVoicePlaying = computed(
  () =>
    voiceAttachment.value !== null &&
    voicePlayer.playingUrl.value === voiceAttachment.value.displayUrl,
)

const isVoiceLoading = computed(
  () =>
    voiceAttachment.value !== null &&
    voicePlayer.loadingUrl.value === voiceAttachment.value.displayUrl,
)

/** 时长显示：整秒不带小数，如 12″ / 12.3″ */
const voiceDuration = computed(() => {
  const seconds = voiceAttachment.value?.duration ?? 0
  if (seconds <= 0) return null
  return Number.isInteger(seconds) ? `${seconds}″` : `${seconds.toFixed(1)}″`
})

function playVoice(): void {
  const url = voiceAttachment.value?.displayUrl
  if (!url) return
  void voicePlayer.toggle(url)
}

function openContextMenu(event: MouseEvent): void {
  // 撤回后的消息没有操作项，临时占位消息也不该有菜单；多选模式点击即选择
  if (deleted.value || props.ephemeral || props.selectMode) return
  if (ui.isMobile) return
  event.preventDefault()
  emit('context', { id: props.message.id, x: event.clientX, y: event.clientY })
}

/** 多选模式下任何点击（capture 阶段）都转为切换选中，阻断图片预览、语音播放等原生行为 */
function onSelectCapture(event: MouseEvent): void {
  if (!props.selectMode || !selectable.value) return
  event.stopPropagation()
  event.preventDefault()
  emit('toggle-select', props.message.id)
}

const ui = useUiStore()

/* ------------------------- 手机端长按菜单 ------------------------- */

const press = useLongPress((x, y) => emit('context', { id: props.message.id, x, y }))

function onTouchStart(event: TouchEvent): void {
  // 撤回后的消息与临时占位没有菜单，桌面端也用不到长按；多选模式下长按无意义
  if (!ui.isMobile || deleted.value || props.ephemeral || props.selectMode) return
  press.onTouchStart(event)
}

/**
 * 手机长按图片后抬手会补一个合成 click，若直接预览就会盖掉刚弹出的菜单。
 * 与 PC 右键只出菜单保持一致：长按消费掉标志，不打开预览；普通点击照常预览。
 */
function previewImage(url: string, event?: MouseEvent): void {
  if (press.consumeLongPressed()) return
  const origin = event?.currentTarget as HTMLElement | null
  emit('preview', url, origin ? origin.getBoundingClientRect() : null)
}

const statusLabel = computed(() => {
  if (props.failed) return '发送失败'
  if (props.pending) return '发送中…'
  return ''
})

/* --------------------------- 连接器调用提示 --------------------------- */

/** 已加载完的图片/贴纸 id：数据到位后再淡入，避免网络图凭空弹出 */
const loadedImages = ref<Set<string>>(new Set())

function markImageLoaded(id: string): void {
  loadedImages.value.add(id)
}

const bilibiliIcon = connectorPresetOf('bilibili')?.icon ?? null
const heweatherIcon = connectorPresetOf('heweather')?.icon ?? null

/** 固化提示：本次回复用过的连接器动作，仅在该次生成的第一条消息上显示 */
const connectorHints = computed(() => {
  if (!props.aiGroupStart || !ui.showConnectorHints) return []
  return (props.message.meta?.ai?.connector ?? []).map((action) => ({
    kind: action.kind,
    icon: action.kind === 'bilibili' ? bilibiliIcon : action.kind === 'weather' ? heweatherIcon : null,
    label:
      action.kind === 'web_search'
        ? '已联网搜索'
        : action.kind === 'fetch'
          ? `已阅读${action.detail ? ` ${action.detail}` : '网页'}`
          : action.kind === 'weather'
            ? '已查询天气'
            : `已获取 B 站视频${action.detail ? `《${action.detail}》` : '资料'}`,
  }))
})

/** 实时提示：占位气泡阶段正在执行的连接器动作或工具调用 */
const liveConnectorLabel = computed(() => {
  if (!props.thinking || !ui.showConnectorHints) return ''
  if (props.liveTool) return `正在调用工具 ${props.liveTool}…`
  if (!props.liveConnector) return ''
  return props.liveConnector === 'web_search'
    ? '正在联网搜索…'
    : props.liveConnector === 'fetch'
      ? '正在阅读网页…'
      : props.liveConnector === 'weather'
        ? '正在查询天气…'
        : '正在获取 B 站视频资料…'
})

/* --------------------------- Markdown 出字 --------------------------- */

/** 出字中每次重写 Markdown 后，把尾部新增的字逐字包上动画 */
watch(
  renderedMarkdown,
  () => {
    if (!charStream.value) return
    const el = markdownBody.value
    if (el) revealAppendedText(el)
  },
  { flush: 'post' },
)

/** 挂载时先记下基线，这样流式的第一批字也能播动画；非流式历史保持原样不播 */
onMounted(() => {
  const el = markdownBody.value
  if (!el) return
  if (charStream.value) {
    takeAppended(el, '')
    revealAppendedText(el)
    return
  }
  takeAppended(el, el.textContent ?? '')
})

/* --------------------------- 代码块复制 --------------------------- */

/** 复制反馈计时器：正文重写会把按钮换掉，定时器只需认元素还在不在 */
let copyTimer = 0

/**
 * 代码块复制走事件委托：正文是 v-html 整段重写的，
 * 按钮上挂监听活不过一帧，只能从容器统一收。
 */
async function onMarkdownClick(event: MouseEvent): Promise<void> {
  const button = (event.target as HTMLElement | null)?.closest('[data-copy-code]')
  if (!button) return
  event.preventDefault()
  event.stopPropagation()

  const code = codeOfCopyButton(button)
  if (code === null) return

  const ok = await copyToClipboard(code)
  button.textContent = ok ? '已复制' : '复制失败'
  button.classList.add('is-copied')
  window.clearTimeout(copyTimer)
  copyTimer = window.setTimeout(() => {
    if (!button.isConnected) return
    button.textContent = '复制'
    button.classList.remove('is-copied')
  }, 1500)
}

onBeforeUnmount(() => window.clearTimeout(copyTimer))
onBeforeUnmount(() => window.clearTimeout(markdownTimer))
</script>

<template>
  <div
    class="group relative px-4 transition-colors"
    :class="[
      mentionMe ? 'bg-mention-soft/50' : '',
      selectMode && selected ? 'bg-accent-soft/60' : '',
      selectMode && selectable ? 'pl-10 cursor-pointer' : '',
      showHeader ? 'mt-[var(--msg-gap)] pt-1' : 'py-0',
      ui.isMobile ? 'active:bg-surface-2/70' : 'hover:bg-surface-2/70',
    ]"
    @click.capture="onSelectCapture"
  >
    <span
      v-if="mentionMe"
      class="absolute top-0 bottom-0 left-0 w-[2px] bg-mention"
    />

    <!-- 多选勾选框：纯指示器，点击行为由整行的 capture 统一处理 -->
    <span
      v-if="selectMode && selectable"
      class="check-pop absolute left-2.5 top-1/2 z-10 flex h-[18px] w-[18px] items-center justify-center rounded-full [translate:0_-50%]"
      :class="
        selected
          ? 'scale-100 bg-accent text-accent-text'
          : 'scale-90 bg-surface-3 text-transparent'
      "
      aria-hidden="true"
    >
      <Icon name="check" :size="10" />
    </span>

    <!-- 旁白：世界里的位置、交易这类变化不是谁说的话，居中弱化，不占头像与气泡 -->
    <div v-if="isNarration" class="flex flex-col items-center py-1">
      <p
        class="max-w-[86%] text-center text-[12px] leading-relaxed break-words whitespace-pre-wrap text-muted italic"
      >
        {{ message.content }}
      </p>
      <WorldReceiptOptions v-if="message.senderType === 'system' && message.type === 'system' && message.meta?.worldActionSuggestion?.kind === 'open_shops'" :message="message" />
    </div>

    <div
      v-else
      class="flex gap-2.5"
      :class="ownSide ? 'flex-row-reverse' : ''"
      @contextmenu="openContextMenu"
      @touchstart.passive="onTouchStart"
      @touchmove.passive="press.onTouchMove"
      @touchend="press.onTouchEnd"
      @touchcancel="press.onTouchEnd"
    >
      <!-- 头像列：同一组内只有首条显示；气泡样式按该侧头像开关决定是否保留占位 -->
      <div v-if="showAvatar" class="w-9 shrink-0">
        <Avatar
          v-if="showHeader"
          :name="senderName"
          :src="senderAvatar ?? null"
          :seed="senderSeed ?? message.senderId ?? message.id"
          :size="36"
        />
      </div>

      <div class="min-w-0 flex-1" :class="contentAlign">
        <!-- 头部：气泡样式按该侧 ID 开关决定是否显示 -->
        <div
          v-if="showIdentityHeader"
          class="flex items-baseline gap-1.5"
          :class="ownSide ? 'justify-end' : ''"
        >
          <span class="text-[13.5px] font-medium text-text-strong">{{ senderName }}</span>
          <!-- 世界人物带身份标记：同样是名字，读者要知道这是店员还是 AI 角色 -->
          <span
            v-if="message.senderType === 'actor' && message.meta?.actor?.role"
            class="rounded bg-surface-3 px-1 text-[10px] text-muted"
            >{{ message.meta?.actor?.role }}</span
          >
          <span v-if="isOwn" class="rounded bg-surface-3 px-1 text-[10px] text-muted">我</span>
          <span class="text-[11px] text-muted">{{ formatMessageTime(message.createdAt) }}<template v-if="message.meta?.worldTime"> · 世界 {{ message.meta.worldTime.hhmm }}</template></span>
          <!-- 置顶标记：不点开置顶列表也要看得出来这条被钉住了 -->
          <Icon v-if="message.pinnedAt" name="pin" :size="11" class="text-muted" />
          <span v-if="message.editedAt && !deleted" class="text-[11px] text-muted">（已编辑）</span>
        </div>

        <p v-if="imStatusLabel && !deleted" class="text-[11px] text-muted">{{ imStatusLabel }}</p>

        <!-- 气泡容器：QQ 风格下文本消息包进气泡（引用也随气泡对齐），其余风格保持平铺 -->
        <div data-message-content class="min-w-0" :class="[bubbleClass, bubbleNeeded ? 'msg-bubble' : '']">
          <!-- 引用：独立引用块，带底色与圆角，和正文拉开层次 -->
          <button
            v-if="message.replyToId && !deleted"
            type="button"
            class="flex max-w-full items-center gap-1.5 rounded-md border-l-2 py-1 pl-2 pr-2.5 text-left text-[12px] transition-colors"
            :class="[
              bubbleNeeded ? '' : 'mt-1 mb-0.5',
              inOwnBubble
                ? 'border-accent-text/60 bg-accent-text/15 text-accent-text/80 hover:bg-accent-text/25 hover:text-accent-text'
                : 'border-accent/40 bg-surface-3/70 text-muted hover:bg-surface-3 hover:text-text',
            ]"
            @click="emit('jump', message.replyToId)"
          >
            <Icon
              name="reply"
              :size="12"
              class="shrink-0"
              :class="inOwnBubble ? 'text-accent-text' : 'text-accent'"
            />
            <span
              class="shrink-0"
              :class="inOwnBubble ? 'text-accent-text' : 'text-accent'"
              >{{ reply?.senderName ?? '某条消息' }}</span
            >
            <span class="min-w-0 truncate">{{ reply?.preview ?? '原消息不在当前记录里' }}</span>
          </button>

          <!-- 撤回 -->
          <p v-if="deleted" class="animate-fade-in py-0.5 text-[13px] text-muted italic">[消息已撤回]</p>

          <!-- 文本（system 已在上面的旁白分支里处理） -->
          <template v-else-if="message.type === 'text'">
            <!-- 动态分享卡片：统一卡片组件，点击回到原动态 -->
            <MomentShareCard v-if="momentCard" :card="momentCard" />
            <template v-else>
              <!-- 连接器提示：本次回复用过的资料来源 -->
              <div
                v-if="connectorHints.length > 0"
                class="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px]"
                :class="ownSide ? 'text-accent-text/75' : 'text-muted'"
              >
                <template v-for="(hint, index) in connectorHints" :key="hint.kind">
                  <span v-if="index > 0" :class="ownSide ? 'text-accent-text/40' : 'text-muted/50'">·</span>
                  <span class="flex items-center gap-1">
                    <SvgIcon v-if="hint.icon" :source="hint.icon" class="h-3 w-3" />
                    <Icon v-else :name="hint.kind === 'web_search' ? 'search' : 'globe'" :size="12" />
                    {{ hint.label }}
                  </span>
                </template>
              </div>

              <!-- 连接器实时提示：思考阶段正在执行的动作 -->
              <div
                v-if="liveConnectorLabel"
                class="mt-1 flex items-center gap-1 text-[11px]"
                :class="ownSide ? 'text-accent-text/75' : 'text-muted'"
              >
                <Icon name="refresh" :size="12" class="animate-spin" />
                {{ liveConnectorLabel }}
              </div>

              <!-- AI / NPC 消息且 Markdown 开启：正文按净化后的 HTML 渲染，流式期间实时成型 -->
              <template v-if="useMarkdown">
                <div
                  ref="markdownBody"
                  class="ai-md msg-text"
                  :class="[
                    ownSide ? 'text-accent-text' : 'text-text',
                    thinking ? (ownSide ? 'text-accent-text/70 italic' : 'text-muted italic') : '',
                  ]"
                  @click="onMarkdownClick"
                  v-html="renderedMarkdown"
                />
              </template>
              <p
                v-else
                class="msg-text text-pretty leading-[1.6] whitespace-pre-wrap break-words"
                :class="[
                  ownSide ? 'text-accent-text' : 'text-text',
                  thinking ? (ownSide ? 'text-accent-text/70 italic' : 'text-muted italic') : '',
                ]"
              >
                <!-- 出字中：逐字从虚到实，结构文本（链接、提及）等出完再解析 -->
                <template v-if="charStream">
                  <template v-for="piece in displayedStreamPieces" :key="piece.key">
                    <span
                      v-if="piece.delay || piece.action"
                      :class="{ 'stream-char': !!piece.delay, 'scene-action': piece.action }"
                      :style="piece.delay ? { animationDelay: piece.delay } : undefined"
                      >{{ piece.text }}</span
                    >
                    <template v-else>{{ piece.text }}</template>
                  </template>
                </template>
                <template v-else>
                  <template v-for="(segment, index) in segments" :key="index">
                    <!-- LOGO 模式：正文里的链接直接替换成 LOGO + 标题（流式中的半截链接仍按普通链接显示） -->
                    <LinkInline
                      v-if="segment.kind === 'link' && linkLogo && !streaming && !thinking"
                      :url="segment.text"
                      :inherit-color="ownSide"
                    />
                    <a
                      v-else-if="segment.kind === 'link'"
                      :href="segment.text"
                      target="_blank"
                      rel="noreferrer"
                      class="hover:underline"
                      :class="ownSide ? 'text-accent-text underline decoration-accent-text/50' : 'text-accent'"
                      >{{ segment.text }}</a
                    >
                    <span
                      v-else-if="segment.kind === 'mention'"
                      class="rounded px-1 font-medium"
                      :class="ownSide ? 'bg-accent-text/25 text-accent-text' : 'bg-accent-soft text-accent'"
                      >{{ segment.text }}</span
                    >
                    <span v-else :class="{ 'scene-action': segment.kind === 'action' }">{{ segment.text }}</span>
                  </template>
                </template>
              </p>

              <!-- 链接卡片：仅卡片模式追加在正文后；流式生成中的半截链接不请求元信息 -->
              <div
                v-if="linkUrls.length > 0 && !streaming && !thinking && !linkLogo"
                class="mt-1.5 space-y-1.5"
              >
                <LinkCard v-for="url in linkUrls" :key="url" :url="url" />
              </div>

              <!-- 助手给出的可执行指令：点了才落地 -->
              <NenoActionCard
                v-if="nenoActions.length > 0"
                :actions="nenoActions"
                :conversation-id="message.conversationId"
              />
            </template>
          </template>

          <!-- 语音：点击播放/停止，转写文本（或合成原文）显示在下方 -->
          <div v-else-if="message.type === 'voice'">
            <button
              type="button"
              class="flex items-center gap-2 rounded-full bg-surface-2 py-2 pl-3 pr-4 transition-colors hover:bg-surface-3"
              :class="ownSide ? 'bg-accent-text/15 text-accent-text hover:bg-accent-text/25' : 'text-text'"
              :aria-label="isVoicePlaying ? '停止播放' : '播放语音'"
              @click="playVoice"
            >
              <Icon
                name="volume"
                :size="16"
                :class="[
                  isVoiceLoading ? 'animate-pulse text-accent' : isVoicePlaying ? 'text-accent' : '',
                  ownSide && !isVoicePlaying && !isVoiceLoading ? 'text-accent-text' : '',
                ]"
              />
              <span class="flex items-end gap-[2px]" aria-hidden="true">
                <span
                  v-for="bar in [10, 16, 7]"
                  :key="bar"
                  class="w-[2px] rounded-full"
                  :class="isVoicePlaying ? 'bg-accent voice-bar' : ownSide ? 'bg-accent-text/50' : 'bg-muted/60'"
                  :style="{ height: `${bar}px`, animationDelay: `${bar % 3 * 120}ms` }"
                />
              </span>
              <span class="min-w-[2ch] text-[12px] tabular-nums">
                {{ voiceDuration ?? '语音' }}
              </span>
            </button>
            <p
              v-if="message.content"
              class="mt-1 text-[13px] leading-relaxed"
              :class="ownSide ? 'text-accent-text/85' : 'text-muted'"
            >
              {{ message.content }}
            </p>
          </div>

          <!-- 图片 -->
          <div v-else-if="isImage" class="mt-1 space-y-1">
            <button
              v-for="attachment in attachments"
              :key="attachment.id"
              type="button"
              class="block cursor-pointer overflow-hidden rounded-lg"
              :style="useReveal ? { width: revealWidth(attachment) } : undefined"
              @click="previewImage(attachment.url, $event)"
            >
              <GridReveal
                v-if="useReveal && attachment.displayUrl"
                :src="attachment.displayUrl"
                :alt="attachment.filename"
                :aspect="
                  attachment.width && attachment.height
                    ? attachment.width / attachment.height
                    : 1
                "
                @error="markImageLoaded(attachment.id)"
              />
              <img
                v-else-if="attachment.displayUrl"
                :src="attachment.displayUrl"
                :alt="attachment.filename"
                class="img-fade max-h-[300px] w-auto max-w-full object-cover"
                :data-loaded="loadedImages.has(attachment.id) ? 'true' : 'false'"
                loading="lazy"
                @load="markImageLoaded(attachment.id)"
                @error="markImageLoaded(attachment.id)"
              />
              <span v-else class="block rounded-lg bg-black/5 px-6 py-8 text-sm text-muted">点击查看图片</span>
            </button>
            <p
              v-if="message.content"
              class="text-[13px] whitespace-pre-wrap break-words"
              :class="imageCaptionBubbleClass"
            >
              {{ message.content }}
            </p>
          </div>

          <!-- 贴纸 -->
          <div v-else-if="isSticker">
            <img
              v-for="attachment in attachments"
              :key="attachment.id"
              :src="attachment.displayUrl"
              :alt="attachment.filename"
              class="img-fade block max-h-[160px] max-w-[200px] rounded-lg object-contain"
              :data-loaded="loadedImages.has(attachment.id) ? 'true' : 'false'"
              @load="markImageLoaded(attachment.id)"
              @error="markImageLoaded(attachment.id)"
            />
          </div>

          <!-- 文件 -->
          <div v-else-if="message.type === 'file'" class="mt-1 space-y-1">
            <a
              v-for="attachment in attachments"
              :key="attachment.id"
              :href="attachment.displayUrl"
              target="_blank"
              class="flex max-w-full items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 transition-colors hover:bg-surface-3"
            >
              <Icon name="folder" :size="18" class="text-accent" />
              <div class="min-w-0">
                <p class="truncate text-[13px] text-text-strong">{{ attachment.filename }}</p>
                <p class="text-[11px] text-muted">
                  {{ Math.max(1, Math.round(attachment.size / 1024)) }} KB
                </p>
              </div>
            </a>
          </div>
        </div>

        <div class="mt-0.5 flex items-center gap-2">
          <span
            v-if="statusLabel"
            :key="statusLabel"
            class="animate-fade-in text-[11px]"
            :class="failed ? 'text-danger' : 'text-muted'"
          >
            {{ statusLabel }}
          </span>
        </div>
      </div>
    </div>

    <!-- hover 操作条 -->
    <div
      v-if="!ui.isMobile && !deleted && !ephemeral && !selectMode && !isNarration"
      class="invisible absolute -top-3 flex translate-y-1 items-center gap-0.5 rounded-lg bg-surface px-1 py-0.5 opacity-0 shadow-[var(--shadow-soft)] transition-[opacity,transform] duration-150 ease-out group-hover:visible group-hover:translate-y-0 group-hover:opacity-100"
      :class="ownSide ? 'left-4' : 'right-4'"
    >
      <button
        type="button"
        class="rounded p-1 text-muted hover:bg-surface-2 hover:text-text"
        title="引用回复"
        aria-label="引用回复"
        @click="emit('reply', message.id)"
      >
        <Icon name="reply" :size="14" />
      </button>
      <button
        v-if="canEdit"
        type="button"
        class="rounded p-1 text-muted hover:bg-surface-2 hover:text-text"
        title="编辑"
        aria-label="编辑"
        @click="emit('edit', message.id)"
      >
        <Icon name="edit" :size="14" />
      </button>
      <button
        type="button"
        class="rounded p-1 text-muted hover:bg-surface-2 hover:text-text"
        title="置顶"
        aria-label="置顶"
        @click="emit('pin', message.id)"
      >
        <Icon name="pin" :size="14" />
      </button>
      <button
        v-if="isOwn"
        type="button"
        class="rounded p-1 text-muted hover:bg-danger/10 hover:text-danger"
        title="撤回"
        aria-label="撤回"
        @click="emit('recall', message.id)"
      >
        <Icon name="trash" :size="14" />
      </button>
    </div>
  </div>
</template>
