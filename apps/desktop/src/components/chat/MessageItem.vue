<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  type ConnectorActionMeta,
  type Message,
  type MomentCard,
  SenderType,
  extractUrls,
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
import { renderMarkdown } from '@/composables/markdown'
import { useUiStore } from '@/stores/ui'

const props = defineProps<{
  message: Message
  senderName: string
  senderAvatar?: string | null
  senderSeed?: string
  isOwn: boolean
  showHeader: boolean
  mentionMe?: boolean
  pending?: boolean
  failed?: boolean
  streaming?: boolean
  /** 同一次 AI 回复的总条数，仅在最后一条显示 */
  aiGroupSize?: number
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
  /** 调试模式：该条 AI 消息的真实用量摘要，空则不显示 */
  debugLine?: string | null
  /** 多选模式：点击整行切换选中，隐藏菜单与操作条 */
  selectMode?: boolean
  selected?: boolean
  /** 群聊会话：简洁样式下靠它决定是否显示发送者名字 */
  isGroup?: boolean
}>()

const emit = defineEmits<{
  (e: 'reply', id: string): void
  (e: 'recall', id: string): void
  (e: 'edit', id: string): void
  (e: 'pin', id: string): void
  (e: 'jump', id: string): void
  (e: 'context', payload: { id: string; x: number; y: number }): void
  (e: 'preview', url: string): void
  (e: 'toggle-select', id: string): void
}>()

const deleted = computed(() => Boolean(props.message.deletedAt))

/** 系统与撤回消息不参与多选 */
const selectable = computed(() => !deleted.value && props.message.type !== 'system')

/* ------------------------- 消息样式（Discord / QQ / 简洁） ------------------------- */

const isQq = computed(() => ui.messageStyle === 'qq')
/** 简洁对话样式：无头像无名字，自己的消息有气泡，对方消息平铺 */
const isSimple = computed(() => ui.messageStyle === 'simple')
/** 自己的消息靠右排布：QQ 与简洁样式共用同一套镜像与主题色 */
const ownSide = computed(() => (isQq.value || isSimple.value) && props.isOwn)

/** 包进气泡的内容：QQ 风格为全部文本消息，简洁样式仅自己的消息；贴纸/图片/文件/系统与撤回消息保持平铺 */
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
    (isQq.value || (isSimple.value && props.isOwn)) &&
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
const contentAlign = computed(() => {
  if (!isQq.value && !isSimple.value) return ''
  if (props.message.type === 'system') return 'flex flex-col items-center'
  return ownSide.value ? 'flex flex-col items-end' : 'flex flex-col items-start'
})

/** 简洁样式下的头部：仅群聊里别人的消息显示一个纯名字，不显示时间与「我」标 */
const simpleHeader = computed(() => isSimple.value && props.isGroup === true && !props.isOwn)

/** 把正文按 @提及 与链接切开，其余原样保留 */
const segments = computed(() => {
  const text = props.message.content
  const parts: Array<{ text: string; kind: 'text' | 'mention' | 'link' }> = []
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
})

/** 仅 AI 文本消息参与 Markdown 渲染，用户消息保持原样 */
const useMarkdown = computed(
  () => ui.aiMarkdown && props.message.senderType === SenderType.Ai && props.message.type === 'text',
)

/** 流式期间也实时渲染当前累积文本，让 Markdown 结构边出边成型 */
const renderedMarkdown = computed(() =>
  useMarkdown.value ? renderMarkdown(props.message.content) : '',
)

const isImage = computed(() => props.message.type === 'image')
const isSticker = computed(() => props.message.type === 'sticker')

/* --------------------------- 流式出字 --------------------------- */

/** 出字切片：空白与拉丁词整体成块，其余逐字；块与块之间才是换行点 */
interface StreamToken {
  text: string
  /** 该块在原文中的起始位置，用来判断是不是这一帧新出的字 */
  start: number
}

/** 落在行首会破坏中文排版的收尾标点，并入前一个块一起出现 */
const CLOSING_PUNCT = /^[，。、；：？！…—～）》」』】”’,.;:?!)\]}]+$/

function tokenize(text: string): StreamToken[] {
  const tokens: StreamToken[] = []
  const pattern = /\n|[^\S\n]+|[A-Za-z0-9][A-Za-z0-9'’._-]*|[\s\S]/gu
  for (const match of text.matchAll(pattern)) {
    const previous = tokens[tokens.length - 1]
    if (previous && CLOSING_PUNCT.test(match[0])) {
      previous.text += match[0]
    } else {
      tokens.push({ text: match[0], start: match.index ?? 0 })
    }
  }
  return tokens
}

/** 逐字渲染只在真正出字时开；思考中的占位行还是整段灰字 */
const charStream = computed(() => props.streaming && !props.thinking && !deleted.value)

const streamTokens = computed(() => (charStream.value ? tokenize(props.message.content) : []))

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
 * 把块拆成「已经稳定」与「这一帧新出」两段：
 * 拉丁词是整块存在的，追加字母时要切开，不能让整个词重播一次模糊。
 */
interface StreamPiece {
  text: string
  /** 有值表示这一帧新出，值为它的错开延迟 */
  delay: string | null
}

const streamPieces = computed<StreamPiece[]>(() => {
  const settled = settledLength.value
  const pieces: StreamPiece[] = []
  let freshIndex = 0

  /** 一次吐很多字时封顶，避免尾巴拖太长 */
  const delayOf = (index: number) => `calc(var(--stagger-char-in) * ${Math.min(index, 11)})`

  for (const token of streamTokens.value) {
    const end = token.start + token.text.length
    if (token.start >= settled) {
      pieces.push({ text: token.text, delay: delayOf(freshIndex) })
      freshIndex += 1
      continue
    }
    if (end <= settled) {
      pieces.push({ text: token.text, delay: null })
      continue
    }

    // 切点不能落在一对 UTF-16 代理中间，否则会切出半个字符
    let cut = settled - token.start
    const lastCode = token.text.charCodeAt(cut - 1)
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) cut -= 1

    pieces.push({ text: token.text.slice(0, cut), delay: null })
    pieces.push({ text: token.text.slice(cut), delay: delayOf(freshIndex) })
    freshIndex += 1
  }

  return pieces
})


/** 正文里的链接：每条都渲染卡片，失败时卡片组件自身降级为不显示 */
const linkUrls = computed(() => extractUrls(props.message.content))

/** 链接展示样式：card 正文后追加信息卡片，logo 正文里的链接直接替换为 LOGO + 标题 */
const linkLogo = computed(() => ui.linkDisplay === 'logo')

/** 命中本地缓存后用 blob URL 展示，离线也能看图；未命中时先用网络地址 */
const cachedUrls = ref<Record<string, string>>({})

watch(
  () => props.message.meta?.attachments,
  async (list) => {
    if (!list || list.length === 0) return
    const resolved = await Promise.all(
      list.map(async (attachment) => {
        try {
          const url = await resolveAttachmentUrl(attachment.url, attachment.kind)
          return url ? ([attachment.id, url] as const) : null
        } catch {
          return null
        }
      }),
    )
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
    displayUrl:
      cachedUrls.value[attachment.id] ??
      resolveFileUrl(attachment.thumbUrl ?? attachment.url) ??
      attachment.url,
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

const statusLabel = computed(() => {
  if (props.failed) return '发送失败'
  if (props.pending) return '发送中…'
  return ''
})

const showAiTail = computed(
  () => Boolean(props.aiGroupSize && props.aiGroupSize > 1 && props.message.aiIndex === props.aiGroupSize - 1),
)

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
</script>

<template>
  <div
    class="group relative px-4 transition-colors"
    :class="[
      mentionMe ? 'bg-mention-soft/50' : '',
      selectMode && selected ? 'bg-accent-soft/60' : '',
      selectMode && selectable ? 'pl-10 cursor-pointer' : '',
      showHeader ? 'mt-2 pt-1' : 'py-0',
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

    <div
      class="flex gap-2.5"
      :class="ownSide ? 'flex-row-reverse' : ''"
      @contextmenu="openContextMenu"
      @touchstart.passive="onTouchStart"
      @touchmove.passive="press.onTouchMove"
      @touchend="press.onTouchEnd"
      @touchcancel="press.onTouchEnd"
    >
      <!-- 头像列：同一组内只有首条显示；简洁样式整体不显示头像 -->
      <div v-if="!isSimple" class="w-9 shrink-0">
        <Avatar
          v-if="showHeader"
          :name="senderName"
          :src="senderAvatar ?? null"
          :seed="senderSeed ?? message.senderId ?? message.id"
          :size="36"
        />
      </div>

      <div class="min-w-0 flex-1" :class="contentAlign">
        <!-- 头部：简洁样式只在群聊里别人的消息上保留纯名字 -->
        <div
          v-if="showHeader && (!isSimple || simpleHeader)"
          class="flex items-baseline gap-1.5"
          :class="ownSide ? 'justify-end' : ''"
        >
          <span class="text-[13.5px] font-medium text-text-strong">{{ senderName }}</span>
          <span v-if="isOwn && !isSimple" class="rounded bg-surface-3 px-1 text-[10px] text-muted">我</span>
          <span v-if="!isSimple" class="text-[11px] text-muted">{{ formatMessageTime(message.createdAt) }}</span>
          <span v-if="message.editedAt && !deleted && !isSimple" class="text-[11px] text-muted">（已编辑）</span>
        </div>

        <!-- 气泡容器：QQ 风格下文本消息包进气泡（引用也随气泡对齐），其余风格保持平铺 -->
        <div class="min-w-0" :class="bubbleClass">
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

          <!-- 文本 -->
          <template v-else-if="message.type === 'text' || message.type === 'system'">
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

              <!-- AI 消息且 Markdown 开启：正文按净化后的 HTML 渲染，流式期间实时成型 -->
              <template v-if="useMarkdown">
                <div
                  class="ai-md text-[13.5px]"
                  :class="[
                    ownSide ? 'text-accent-text' : 'text-text',
                    thinking ? (ownSide ? 'text-accent-text/70 italic' : 'text-muted italic') : '',
                  ]"
                  v-html="renderedMarkdown"
                />
                <span v-if="streaming" class="typing-caret ml-0.5" />
              </template>
              <p
                v-else
                class="text-pretty text-[13.5px] leading-[1.6] whitespace-pre-wrap break-words"
                :class="[
                  ownSide ? 'text-accent-text' : 'text-text',
                  message.type === 'system' ? 'text-[12px] text-muted' : '',
                  thinking ? (ownSide ? 'text-accent-text/70 italic' : 'text-muted italic') : '',
                ]"
              >
                <!-- 出字中：逐字从虚到实，结构文本（链接、提及）等出完再解析 -->
                <template v-if="charStream">
                  <template v-for="(piece, index) in streamPieces" :key="index">
                    <br v-if="piece.text === '\n'" />
                    <span
                      v-else
                      :class="piece.delay ? 'stream-char' : ''"
                      :style="piece.delay ? { animationDelay: piece.delay } : undefined"
                      >{{ piece.text }}</span
                    >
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
                    <span v-else>{{ segment.text }}</span>
                  </template>
                </template>
                <span v-if="streaming" class="typing-caret ml-0.5" />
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
              class="mt-1 text-[12.5px] leading-relaxed"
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
              class="block overflow-hidden rounded-lg"
              @click="emit('preview', attachment.displayUrl)"
            >
              <img
                :src="attachment.displayUrl"
                :alt="attachment.filename"
                class="img-fade max-h-[300px] w-auto max-w-full object-cover"
                :data-loaded="loadedImages.has(attachment.id) ? 'true' : 'false'"
                loading="lazy"
                @load="markImageLoaded(attachment.id)"
                @error="markImageLoaded(attachment.id)"
              />
            </button>
            <p v-if="message.content" class="text-[13px]">{{ message.content }}</p>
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
          <span v-if="showAiTail" class="text-[11px] text-muted">共 {{ aiGroupSize }} 条</span>
          <span v-if="debugLine" class="truncate font-mono text-[10px] text-muted/70">
            {{ debugLine }}
          </span>
        </div>
      </div>
    </div>

    <!-- hover 操作条 -->
    <div
      v-if="!ui.isMobile && !deleted && !ephemeral && !selectMode"
      class="invisible absolute -top-3 flex items-center gap-0.5 rounded-lg bg-surface px-1 py-0.5 opacity-0 shadow-[var(--shadow-soft)] transition-opacity duration-100 group-hover:visible group-hover:opacity-100"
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
        v-if="isOwn"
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
