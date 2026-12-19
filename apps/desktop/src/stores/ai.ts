import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import {
  ApiErrorCode,
  ChatMode,
  dayKeyOf,
  estimateTokens,
  SEGMENT_REPLY_DEFAULTS,
  stripStickerMarkers,
  ulid,
  type AiGlobalSettings,
  type AiMemoryFact,
  type AiMemorySummary,
  type AiPersona,
  type AiProvider,
  type AiSchedule,
  type AiScheduleItem,
  type AttachmentRef,
  type ConnectorActionMeta,
  type Message,
  type MessageMeta,
  type SegmentRule,
} from '@nenochat/shared'
import { aiApi } from '@/api/ai'
import { ApiError } from '@/api/http'
import { listPersonas, prunePersonas, upsertPersona as upsertPersonaRow } from '@/db/dao/ai'
import { hasLocalDb } from '@/platform/db'
import { useAuthStore } from './auth'
import { useConversationsStore } from './conversations'
import { useMessagesStore } from './messages'
import { useServersStore } from './servers'


/** 一次生成请求的形态：普通一轮 / 重生成 / 接着写 */
export type GenerationMode = 'reply' | 'regenerate' | 'continue'

/** 接着写时交给模型的临时指令：不落成用户消息，只作为本轮输入 */
const CONTINUE_INSTRUCTION = '（接着你上一条回复继续往下写，不要重复已经说过的话，也不要重新开场。）'

/**
 * rAF 合帧：把逐 token 的流式增量收敛到每帧最多一次响应式写入。
 * 每个 token 都重建消息对象会让消息列表对着 ~300 行重算一遍布局；
 * 没有 rAF 的环境（单测）退化为 16ms 定时器。
 */
function scheduleFrame(callback: () => void): number {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(callback)
  return setTimeout(callback, 16) as unknown as number
}

function cancelFrame(handle: number | null): void {
  if (handle == null) return
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle)
  else clearTimeout(handle as unknown as ReturnType<typeof setTimeout>)
}

/** 识图提示词：描述结果会作为文字注记进入主模型提示词 */
const VISION_PROMPT =
  '请客观描述这张图片的内容：主体、场景、画面里的文字等关键信息。' +
  '不超过 120 字，这段描述会交给另一个无法看图的 AI 用于回复用户。' +
  '直接输出描述正文，不要任何开场白或解释。'

/**
 * AI 会话编排。
 * 生成全部由服务端完成：开了流式就逐字推送，
 * 开了分段就切好一段发一段，均通过 WS 事件实时驱动界面。
 */
export const useAiStore = defineStore('ai', () => {
  const providers = ref<AiProvider[]>([])
  const personas = ref<AiPersona[]>([])
  const globalSettings = ref<AiGlobalSettings | null>(null)
  /** 角色列表的加载状态：load 守卫用，服务端拉取成功才算 loaded */
  const loading = ref(false)
  const loaded = ref(false)
  /** loaded 标记属于哪个服务器；切服后旧标记作废，必须重新拉取 */
  const loadedServerId = ref<string | null>(null)
  const streaming = ref<
    Record<
      string,
      {
        generationId: string
        text: string
        /** 服务端段序号：切段后推进，迟到的旧段增量据此丢弃 */
        index?: number
        /** 已切段、尚无正式消息上屏的文本：继续挂在流式气泡上占位，等对应消息到达后移除 */
        held?: string[]
      }
    >
  >({})
  const generating = ref<Record<string, boolean>>({})
  /** 生成中正在执行的连接器动作（B 站 / 抓网页 / 搜索 / 天气），用于占位气泡的实时提示 */
  const connectorLive = ref<Record<string, ConnectorActionMeta['kind'] | null>>({})
  /** 生成中正在调用的 MCP / 技能工具（人类可读名），占位气泡实时提示 */
  const toolLive = ref<Record<string, string | null>>({})
  /** 生成中工具类别（语音/图像/普通），头部输入中动画据此切换 */
  const toolCategoryLive = ref<Record<string, 'voice' | 'image' | 'tool' | null>>({})
  /** GalGame 模式的快捷回复候选：按会话保存，AI 完成一轮回复后刷新 */
  const suggestions = ref<Record<string, string[]>>({})
  /** 候选生成中：界面显示占位胶囊 */
  const suggestionLoading = ref<Record<string, boolean>>({})
  /** 各 AI 会话的对话模式；服务端是唯一真相，这里只做界面镜像 */
  const sessionModes = ref<Record<string, ChatMode>>({})
  let modeRevision = 0
  /** 最近一轮生成的错误，保留结构化字段供前端解释上游状态码 */
  const lastError = ref<unknown>(null)
  /** 各服务商的模型列表缓存；刷新后由设置页重新拉取 */
  const modelsByProvider = ref<Record<string, string[]>>({})
  const loadingModels = ref<Record<string, boolean>>({})

  const auth = useAuthStore()
  const messages = useMessagesStore()
  const conversations = useConversationsStore()

  const providerById = computed(() => new Map(providers.value.map((p) => [p.id, p])))
  const personaById = computed(() => new Map(personas.value.map((p) => [p.id, p])))
  /** 用户自己的角色：内置助手与通用助手容器都不进任何选人列表，但仍留在 personas 里供会话解析 */
  const userPersonas = computed(() => personas.value.filter((p) => !p.isSystem && !p.isAssistant))
  /** 通用助手（关闭角色扮演后的独立智能体）的角色 id 集合：会话列表按它区分两种模式 */
  const assistantPersonaIds = computed(
    () => new Set(personas.value.filter((p) => p.isAssistant).map((p) => p.id)),
  )

  /** 当前服务器 id：角色、服务商与全局设置都按服务器隔离 */
  function currentServerId(): string {
    return useServersStore().currentId ?? ''
  }

  /** 记录/清除某会话正在执行的连接器动作；kind 传 null 表示结束 */
  function setConnectorLive(conversationId: string, kind: ConnectorActionMeta['kind'] | null): void {
    if (kind) connectorLive.value = { ...connectorLive.value, [conversationId]: kind }
    else delete connectorLive.value[conversationId]
  }

  /** 记录/清除某会话正在调用的工具；tool 传 null 表示结束 */
  function setToolLive(
    conversationId: string,
    tool: string | null,
    category: 'voice' | 'image' | 'tool' = 'tool',
  ): void {
    if (tool) {
      toolLive.value = { ...toolLive.value, [conversationId]: tool }
      toolCategoryLive.value = { ...toolCategoryLive.value, [conversationId]: category }
    } else {
      delete toolLive.value[conversationId]
      delete toolCategoryLive.value[conversationId]
    }
  }

  /** 从服务端拉取并缓存某个服务商的模型列表；失败时保留旧列表 */
  async function loadModels(providerId: string): Promise<string[]> {
    if (loadingModels.value[providerId]) return modelsByProvider.value[providerId] ?? []
    loadingModels.value = { ...loadingModels.value, [providerId]: true }
    try {
      const result = await aiApi.providerModels(providerId)
      modelsByProvider.value = { ...modelsByProvider.value, [providerId]: result.models }
      return result.models
    } finally {
      const next = { ...loadingModels.value }
      delete next[providerId]
      loadingModels.value = next
    }
  }

  /* ------------------------------- 角色日程 ------------------------------- */

  /** 内存里的当天日程：按 personaId + dayKey 缓存，不落本地库 */
  const schedules = ref<Record<string, AiSchedule>>({})
  const schedulePending = new Map<string, Promise<AiSchedule | null>>()

  function scheduleKeyOf(personaId: string, dayKey: string): string {
    // 带上服务器：不同服务器上可能存在同 id 的角色，缓存不能互相命中
    return `${currentServerId()}:${personaId}:${dayKey}`
  }

  function cachedSchedule(personaId: string, dayKey = dayKeyOf()): AiSchedule | null {
    return schedules.value[scheduleKeyOf(personaId, dayKey)] ?? null
  }

  function rememberSchedule(schedule: AiSchedule): AiSchedule {
    schedules.value = { ...schedules.value, [scheduleKeyOf(schedule.personaId, schedule.dayKey)]: schedule }
    return schedule
  }

  /** 确保某个角色当天有日程；已缓存直接返回 */
  async function ensureSchedule(
    personaId: string,
    options: { dayKey?: string; force?: boolean } = {},
  ): Promise<AiSchedule | null> {
    const persona = personaById.value.get(personaId)
    // 通用助手是独立智能体，没有角色日程
    if (!persona || persona.isAssistant) return null
    const dayKey = options.dayKey ?? dayKeyOf()

    if (!options.force) {
      const cached = cachedSchedule(personaId, dayKey)
      if (cached) return cached
    }

    const key = scheduleKeyOf(personaId, dayKey)
    const pending = schedulePending.get(key)
    if (pending) return pending

    const task = (async (): Promise<AiSchedule | null> => {
      try {
        const result = options.force
          ? await aiApi.regenerateSchedule(personaId, dayKey)
          : await aiApi.ensureSchedule(personaId, dayKey)
        if (result.schedule) return rememberSchedule(result.schedule)
        return cachedSchedule(personaId, dayKey)
      } catch (e) {
        // 手动重新生成失败要明确报错；自动补日程失败则回退到已有内容
        if (options.force) throw e
        const cached = cachedSchedule(personaId, dayKey)
        if (cached) return cached
        throw e
      } finally {
        schedulePending.delete(key)
      }
    })()

    schedulePending.set(key, task)
    return task
  }

  /** 手动保存当天日程（面板编辑） */
  async function saveScheduleItems(
    personaId: string,
    dayKey: string,
    items: AiScheduleItem[],
  ): Promise<AiSchedule> {
    const result = await aiApi.saveSchedule(personaId, { dayKey, items, source: 'manual' })
    return rememberSchedule(result.schedule)
  }

  /** 分段规则以全局设置为准；离线读不到设置时退回默认规则 */
  function currentSegmentRule(): SegmentRule {
    const settings = globalSettings.value
    return {
      enabled: settings?.segmentEnabled ?? SEGMENT_REPLY_DEFAULTS.enabled,
      pattern: settings?.segmentPattern ?? SEGMENT_REPLY_DEFAULTS.pattern,
    }
  }

  /** 调试开关：全局设置里的 debugMode */
  function debugEnabled(): boolean {
    return globalSettings.value?.debugMode ?? false
  }

  /** GalGame 模式：全局设置里的 galgameEnabled */
  function galgameEnabled(): boolean {
    return globalSettings.value?.galgameEnabled ?? false
  }

  /** 某个会话当前的模式；还没拉到时按日常处理，与老会话行为一致 */
  function chatModeOf(conversationId: string): ChatMode {
    return sessionModes.value[conversationId] ?? ChatMode.Daily
  }

  /**
   * 切换会话模式：先本地生效再请求，失败回滚。
   * 模式决定下一轮怎么拼提示词，界面上先说切好了、服务端却失败，是最坏的情况。
   */
  async function refreshChatModes(isCurrent: () => boolean): Promise<void> {
    const revision = modeRevision
    try {
      const result = await aiApi.sessions()
      if (isCurrent() && revision === modeRevision) sessionModes.value = Object.fromEntries(result.sessions.map((item) => [item.conversationId, item.chatMode]))
    } catch { /* Keep the current modes when offline or on an older server. */ }
  }

  async function setChatMode(conversationId: string, mode: ChatMode): Promise<void> {
    const previous = chatModeOf(conversationId)
    if (previous === mode) return
    const revision = ++modeRevision
    const owner = JSON.stringify(auth.draftOwner)
    sessionModes.value = { ...sessionModes.value, [conversationId]: mode }
    try {
      const result = await aiApi.setChatMode(conversationId, mode)
      if (result.sessions && revision === modeRevision && owner === JSON.stringify(auth.draftOwner)) sessionModes.value = Object.fromEntries(result.sessions.map((item) => [item.conversationId, item.chatMode]))
    } catch (error) {
      if (revision === modeRevision && owner === JSON.stringify(auth.draftOwner)) sessionModes.value = { ...sessionModes.value, [conversationId]: previous }
      throw error instanceof Error ? error : new Error('切换对话模式失败')
    }
  }

  /**
   * 全局自动互动设置；读取失败时保持 null，界面按默认值渲染。
   * guard 用来丢弃切服之后才回来的旧响应，避免旧服务器的开关盖住新服务器。
   */
  async function loadSettings(guard?: () => boolean): Promise<void> {
    try {
      const result = await aiApi.settings()
      if (guard?.()) return
      globalSettings.value = result.settings
    } catch {
      /* 离线或老服务端：先不显示 */
    }
  }

  async function saveSettings(patch: Partial<Omit<AiGlobalSettings, 'updatedAt'>>): Promise<void> {
    // 先本地生效，避免开关回弹；服务端失败再用返回值纠正
    const current = globalSettings.value
    if (current) globalSettings.value = { ...current, ...patch }
    try {
      const result = await aiApi.updateSettings(patch)
      globalSettings.value = result.settings
    } catch {
      await loadSettings()
      throw new Error('保存全局设置失败')
    }
  }

  /* --------------------- 服务器切换时的内存态清理 --------------------- */

  /** load 代次：切服或重置后递增，还没回来的旧请求按代次丢弃 */
  let loadSeq = 0
  /** 正在加载的服务器：同服重复请求合并，跨服请求各自进行 */
  let loadingServerId: string | null = null

  /**
   * 丢掉所有跟着服务器走的内存态。
   * 角色、服务商、全局设置、模型缓存、日程缓存与生成中的气泡都属于某一台服务器，
   * 换服后必须全部作废，否则新服务器会看到上一台服务器的「幽灵角色」。
   */
  function dropServerScopedState(): void {
    // loaded 只对拉取时的服务器成立，状态一清就必须连带作废
    loaded.value = false
    personas.value = []
    providers.value = []
    globalSettings.value = null
    modelsByProvider.value = {}
    loadingModels.value = {}
    schedules.value = {}
    schedulePending.clear()
    recentTurns.clear()
    lastError.value = null
    lastErrorConversationId.value = null
    failedReplies.value = {}
    stopPending.value = {}
    for (const timer of serverWatchdogs.values()) clearTimeout(timer)
    serverWatchdogs.clear()
    activeServerTurns.clear()
    finishedServerTurns.clear()
    for (const frame of pendingDeltaFrames.values()) cancelFrame(frame)
    pendingDeltaFrames.clear()
    pendingDeltas.clear()
    streaming.value = {}
    generating.value = {}
    connectorLive.value = {}
    toolLive.value = {}
    toolCategoryLive.value = {}
    suggestions.value = {}
    suggestionLoading.value = {}
    suggestionSeq.clear()
    sessionModes.value = {}
  }

  /** 切换服务器 / 退出登录时清空内存态，交由下一次 load 重新按当前服务器拉取 */
  function reset(): void {
    loadSeq += 1
    loading.value = false
    loadingServerId = null
    loaded.value = false
    loadedServerId.value = null
    dropServerScopedState()
  }

  async function load(force = false): Promise<void> {
    // 通讯录与新建聊天每次打开都会调 load，不做守卫的话每次都白拉 3 个接口并重写角色镜像；
    // 保存角色后的手动刷新传 force。离线时不标记 loaded，联网后再拉。
    const serverId = currentServerId()
    if (loading.value && loadingServerId === serverId) return
    // loaded 只对拉取时的服务器有效：切服后标记作废，必须重新走一遍
    if (loaded.value && !force && loadedServerId.value === serverId) return

    const seq = ++loadSeq
    loading.value = true
    loadingServerId = serverId
    // 换了服务器先清空：旧服务的角色留在列表里就是幽灵数据的根源
    if (loadedServerId.value !== serverId) dropServerScopedState()

    /** 本次请求是否已经过期：又发生了切服或重置 */
    const stale = () => seq !== loadSeq || currentServerId() !== serverId

    try {
      // 先出本地镜像（断网也有角色列表），再拉服务端覆盖
      if (hasLocalDb() && serverId) {
        const local = await listPersonas(serverId)
        if (stale()) return
        // 镜像本身就按服务器隔离，为空也要覆盖——不能保留上一台服务器的列表
        personas.value = local
      }

      try {
        const [providerResult, personaResult, sessionResult] = await Promise.all([
          aiApi.providers(),
          aiApi.personas(),
          // 老服务端没有这个接口：拿不到就全按日常处理，不能因此整页失败
          aiApi.sessions().catch(() => ({ sessions: [] as Array<{ conversationId: string; chatMode: ChatMode }> })),
          loadSettings(stale),
        ])
        if (stale()) return
        providers.value = providerResult.providers
        personas.value = personaResult.personas
        sessionModes.value = Object.fromEntries(
          sessionResult.sessions.map((item) => [item.conversationId, item.chatMode]),
        )
        loaded.value = true
        loadedServerId.value = serverId

        if (hasLocalDb() && serverId) {
          for (const persona of personaResult.personas) {
            await upsertPersonaRow(serverId, persona)
          }
          // 服务端已经没有的角色要从镜像里删掉，否则断网时会冒出来
          await prunePersonas(
            serverId,
            personaResult.personas.map((persona) => persona.id),
          )
        }
        // 模型列表随服务商一起补齐；失败静默，设置页可手动刷新
        for (const provider of providers.value) {
          if (!modelsByProvider.value[provider.id]) {
            void loadModels(provider.id).catch(() => undefined)
          }
        }
      } catch {
        /* 离线：保留本地镜像，下次打开再拉 */
      }
    } finally {
      // 只有最新一次请求有权清掉加载状态，迟到的旧请求不能把新请求的 loading 关掉
      if (seq === loadSeq) {
        loading.value = false
        loadingServerId = null
      }
    }
  }

  /** sync 落库后同步内存，避免通讯录与角色列表要等下一次 load */
  function upsertLocal(persona: AiPersona): void {
    const index = personas.value.findIndex((p) => p.id === persona.id)
    if (index >= 0) personas.value[index] = { ...personas.value[index], ...persona }
    else personas.value = [...personas.value, persona]
  }

  /** 角色保存成功后同步内存与离线镜像，不必等下一轮同步 */
  function applyPersona(persona: AiPersona): void {
    upsertLocal(persona)
    const serverId = currentServerId()
    if (hasLocalDb() && serverId) {
      void upsertPersonaRow(serverId, persona).catch(() => undefined)
    }
  }

  function removeLocal(personaId: string): void {
    personas.value = personas.value.filter((p) => p.id !== personaId)
  }

  function personaOf(conversationId: string): AiPersona | null {
    const conversation = conversations.byId.get(conversationId)
    if (!conversation?.aiPersonaId) return null
    return personaById.value.get(conversation.aiPersonaId) ?? null
  }

  /**
   * 取会话绑定的角色；本地角色表还没有它（例如刚在服务端新建的通用助手、
   * 或冷启动镜像还没拉全）时强制重拉一次角色列表再找。
   * 不这么做的话新会话会直接报「这个会话没有绑定 AI 角色」。
   */
  async function resolvePersona(conversationId: string): Promise<AiPersona | null> {
    const cached = personaOf(conversationId)
    if (cached) return cached
    await load(true).catch(() => undefined)
    return personaOf(conversationId)
  }

  function providerOf(persona: AiPersona | null): AiProvider | null {
    if (!persona) return null
    return (
      (persona.providerId ? providerById.value.get(persona.providerId) : undefined) ??
      providers.value.find((p) => p.isDefault) ??
      providers.value[0] ??
      null
    )
  }

  /** 流式气泡完整文案：已切段占位文本 + 当前正在收到的正文 */
  function streamingDisplayText(entry: { text: string; held?: string[] } | undefined): string {
    if (!entry) return ''
    return (entry.held?.join('') ?? '') + entry.text
  }

  function streamTextOf(conversationId: string): string {
    // 表情标记落库时才拆成真正的表情消息，打字气泡里不能露出原始标记
    return stripStickerMarkers(streamingDisplayText(streaming.value[conversationId]))
  }

  function isGenerating(conversationId: string): boolean {
    return Boolean(generating.value[conversationId])
  }

  /** 服务端密钥模式：交给服务端生成，进度靠 WS 事件推进，结束后由 ai.done 收尾 */
  async function generateOnServer(
    conversationId: string,
    persona: AiPersona,
    provider: AiProvider,
    content: string,
    clientNonce: string,
    mode: GenerationMode = 'reply',
    regenerateMessageId?: string,
    userMessageId?: string,
    retry = false,
    sceneNote?: string,
  ): Promise<void> {
    const turn: ServerTurn = { clientNonce, userMessageId, sceneNote }
    delete failedReplies.value[conversationId]
    activeServerTurns.set(conversationId, turn)
    generating.value[conversationId] = true
    armServerWatchdog(conversationId)
    try {
      const existing = await requestGeneration(conversationId, provider, content, clientNonce, {
        mode,
        regenerateMessageId,
        retryUserMessageId: retry || sceneNote ? userMessageId : undefined,
        sceneNote,
      }, turn)
      // 回查到的这一轮早就跑完了：本端的 ai.done 是在断线期间错过的，
      // 直接按终态收尾，否则「生成中」要挂到看门狗超时才散
      if (activeServerTurns.get(conversationId) !== turn) return
      if (existing && existing.status !== 'streaming') {
        settleReconciledTurn(conversationId, turn, existing)
      } else if (!existing) {
        // HTTP 已返回但可能错过 WS 终态；幂等重发可先于原请求结束，回查后再收尾。
        await reconcileServerTurn(conversationId, turn)
      }
    } catch (e) {
      if (activeServerTurns.get(conversationId) !== turn) return
      activeServerTurns.delete(conversationId)
      delete stopPending.value[conversationId]
      dropServerDelta(conversationId)
      delete streaming.value[conversationId]
      disarmServerWatchdog(conversationId)
      generating.value[conversationId] = false
      if (turn.stopAccepted) return
      if (turn.userMessageId) {
        failedReplies.value[conversationId] = { userMessageId: turn.userMessageId, error: e, sceneNote: turn.sceneNote }
      }
      throw e
    }
  }

  /**
   * 按 nonce 回查服务端这一轮生成。查不到（含离线、请求确实没到）返回 null，
   * 由调用方决定是否补发。
   */
  async function findGeneration(
    conversationId: string,
    clientNonce: string,
  ): Promise<GenerationLookup | null> {
    try {
      const result = await aiApi.findGeneration(conversationId, clientNonce)
      return result.generation ?? null
    } catch {
      return null
    }
  }

  /**
   * 把这一轮生成请求送出去，返回「回查到的已有生成」。
   * 退到后台时系统会掐断这次 HTTP，回执收不到不代表服务端没开工：
   * 先回查一次，确认已经在跑就交给 WS 事件收尾；确实没开工才补发一次。
   * 服务端按 clientNonce 幂等，补发不会多出一份回复。
   */
  async function requestGeneration(
    conversationId: string,
    provider: AiProvider,
    content: string,
    clientNonce: string,
    extra: { mode: GenerationMode; regenerateMessageId?: string; retryUserMessageId?: string; sceneNote?: string },
    turn: ServerTurn,
  ): Promise<GenerationLookup | null> {
    const body = {
      conversationId,
      content,
      clientNonce,
      providerId: provider.id,
      // 时间按本机时区渲染，服务端容器时区不可信
      tzOffset: -new Date().getTimezoneOffset(),
      // 重生成 / 接着写都由服务端决定要不要落用户消息，模式必须显式带上
      mode: extra.mode,
      ...(extra.regenerateMessageId ? { regenerateMessageId: extra.regenerateMessageId } : {}),
    }
    const retryUserMessageId = extra.retryUserMessageId
    const start = (): ReturnType<typeof aiApi.startGeneration> => {
      if (extra.sceneNote && retryUserMessageId) {
        return aiApi.startSceneNote({ ...body, retryUserMessageId, sceneNote: extra.sceneNote })
      }
      return retryUserMessageId
        ? aiApi.retryGeneration({ ...body, retryUserMessageId })
        : aiApi.startGeneration(body)
    }
    try {
      await start()
      return null
    } catch (e) {
      const existing = await findGeneration(conversationId, clientNonce)
      if (existing) return existing
      if (turn.stopAccepted || activeServerTurns.get(conversationId) !== turn) throw e
      try {
        await start()
        return null
      } catch (retryError) {
        const found = await findGeneration(conversationId, clientNonce)
        if (found) return found
        throw new Error(retryError instanceof Error ? retryError.message : '回复没有生成出来')
      }
    }
  }

  /* ------------------- 服务端流式回复：WS 事件驱动 ------------------- */

  interface ServerTurn {
    clientNonce: string
    userMessageId?: string
    stopAccepted?: boolean
    sceneNote?: string
  }
  interface GenerationLookup {
    id: string
    status: string
    messageIds?: string[]
  }

  const activeServerTurns = new Map<string, ServerTurn>()
  const finishedServerTurns = new Map<string, string>()
  const failedReplies = ref<Record<string, { userMessageId: string; error: unknown; sceneNote?: string }>>({})
  const stopPending = ref<Record<string, boolean>>({})
  const lastErrorConversationId = ref<string | null>(null)

  function canStopServerTurn(conversationId: string): boolean {
    return isGenerating(conversationId) && activeServerTurns.has(conversationId)
  }

  async function stopServerTurn(conversationId: string): Promise<void> {
    const turn = activeServerTurns.get(conversationId)
    if (!turn || stopPending.value[conversationId]) return
    stopPending.value[conversationId] = true
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        if (activeServerTurns.get(conversationId) !== turn) return
        const result = await aiApi.cancelGeneration(conversationId, turn.clientNonce)
        if (result.ok) {
          turn.stopAccepted = true
          return   // 服务端落下已显示的文字并发终态后，再退出等待
        }
        await reconcileServerTurn(conversationId, turn)
        if (activeServerTurns.get(conversationId) !== turn) return
        if (attempt < 3) await new Promise<void>((resolve) => setTimeout(resolve, 125))
      }
      throw new Error('未能停止生成，请稍后重试')
    } catch (e) {
      if (activeServerTurns.get(conversationId) === turn) throw e
    } finally {
      if (activeServerTurns.get(conversationId) === turn && !turn.stopAccepted) delete stopPending.value[conversationId]
    }
  }

  function settleReconciledTurn(conversationId: string, turn: ServerTurn, found: GenerationLookup): void {
    const payload = { generationId: found.id, conversationId, clientNonce: turn.clientNonce }
    if (found.status === 'error') {
      applyServerError({ ...payload, message: 'AI 回复失败', messageIds: found.messageIds })
    } else {
      applyServerDone({ ...payload, cancelled: found.status === 'cancelled' }, found.status !== 'done')
    }
  }

  async function reconcileServerTurn(conversationId: string, turn: ServerTurn): Promise<void> {
    const found = await findGeneration(conversationId, turn.clientNonce)
    if (!found || found.status === 'streaming' || activeServerTurns.get(conversationId) !== turn) return
    settleReconciledTurn(conversationId, turn, found)
  }

  /** 增量不参与补同步：旧的半截文字可能已落成正式消息，不要留到重连后。 */
  function discardServerStreamText(): void {
    for (const [id, stream] of Object.entries(streaming.value)) {
      dropServerDelta(id)
      stream.text = ''
    }
  }

  function reconcileServerTurns(): void {
    for (const [id, turn] of activeServerTurns) void reconcileServerTurn(id, turn)
  }

  /** 服务端异常没发 ai.done 时的兜底，避免「生成中」状态卡死 */
  const serverWatchdogs = new Map<string, ReturnType<typeof setTimeout>>()

  function armServerWatchdog(conversationId: string): void {
    disarmServerWatchdog(conversationId)
    serverWatchdogs.set(
      conversationId,
      setTimeout(() => {
        serverWatchdogs.delete(conversationId)
        activeServerTurns.delete(conversationId)
        delete stopPending.value[conversationId]
        dropServerDelta(conversationId)
        generating.value[conversationId] = false
        delete streaming.value[conversationId]
      }, 180000),
    )
  }

  function disarmServerWatchdog(conversationId: string): void {
    const timer = serverWatchdogs.get(conversationId)
    if (timer) {
      clearTimeout(timer)
      serverWatchdogs.delete(conversationId)
    }
  }

  /* ---------- 服务端逐字增量的合帧缓冲 ----------
     每 token 直接写 streaming 会让消息列表跟着每 token 重算布局；
     先攒进普通 Map，rAF 一帧最多往响应式对象写一次。 */

  const pendingDeltas = new Map<string, string>()
  const pendingDeltaFrames = new Map<string, number>()

  /** 把攒着的增量写进气泡；顺带取消未触发的合帧 */
  function flushServerDelta(conversationId: string): void {
    const frame = pendingDeltaFrames.get(conversationId)
    if (frame != null) {
      cancelFrame(frame)
      pendingDeltaFrames.delete(conversationId)
    }
    const buffered = pendingDeltas.get(conversationId)
    if (buffered == null) return
    pendingDeltas.delete(conversationId)
    const current = streaming.value[conversationId]
    if (current) current.text += buffered
  }

  /** 丢弃未合帧的增量：换代或切段时，这些文本按旧行为本来就不再展示 */
  function dropServerDelta(conversationId: string): void {
    const frame = pendingDeltaFrames.get(conversationId)
    if (frame != null) {
      cancelFrame(frame)
      pendingDeltaFrames.delete(conversationId)
    }
    pendingDeltas.delete(conversationId)
  }

  /** 服务端逐字推送：增量接到打字气泡上（按帧合并写入） */
  function applyServerDelta(payload: {
    generationId: string
    conversationId: string
    clientNonce?: string
    index: number
    delta: string
  }): void {
    const turn = activeServerTurns.get(payload.conversationId)
    if (turn && payload.clientNonce && payload.clientNonce !== turn.clientNonce) return
    if (finishedServerTurns.get(payload.conversationId) === payload.generationId) return
    const target = streaming.value[payload.conversationId]
    if (target?.generationId === payload.generationId && payload.index < (target.index ?? 0)) return
    if (!target || target.generationId !== payload.generationId || target.index !== payload.index) {
      dropServerDelta(payload.conversationId)
      streaming.value[payload.conversationId] = { generationId: payload.generationId, index: payload.index, text: payload.delta }
      return
    }
    pendingDeltas.set(
      payload.conversationId,
      (pendingDeltas.get(payload.conversationId) ?? '') + payload.delta,
    )
    if (pendingDeltaFrames.has(payload.conversationId)) return
    pendingDeltaFrames.set(
      payload.conversationId,
      scheduleFrame(() => {
        pendingDeltaFrames.delete(payload.conversationId)
        flushServerDelta(payload.conversationId)
      }),
    )
  }

  /** 一段话切好了：当前正文先记进占位，正式消息上屏后再摘掉 */
  function applyServerSegment(payload: {
    generationId: string
    conversationId: string
    clientNonce?: string
    index: number
    text: string
  }): void {
    const turn = activeServerTurns.get(payload.conversationId)
    if (turn && payload.clientNonce && payload.clientNonce !== turn.clientNonce) return
    if (finishedServerTurns.get(payload.conversationId) === payload.generationId) return
    const target = streaming.value[payload.conversationId]
    if (target && (target.generationId !== payload.generationId || payload.index < (target.index ?? 0))) return
    dropServerDelta(payload.conversationId)
    if (!target || target.generationId !== payload.generationId) {
      streaming.value[payload.conversationId] = {
        generationId: payload.generationId,
        index: payload.index + 1,
        text: '',
      }
      return
    }
    // 切段时把当前正文挪进占位，正式消息上屏后再按段摘掉
    if (target.text) target.held = [...(target.held ?? []), target.text]
    target.text = ''
    // 推进序号：迟到的旧段增量会被 applyServerDelta 丢弃
    target.index = payload.index + 1
  }

  /** 本轮通过流式气泡逐字展示过、刚落库的消息：列表不再重播整行入场 */
  const streamedMessageIds = new Set<string>()
  const STREAMED_ID_LIMIT = 200

  function markStreamedMessage(id: string): void {
    streamedMessageIds.add(id)
    while (streamedMessageIds.size > STREAMED_ID_LIMIT) {
      const oldest = streamedMessageIds.values().next().value
      if (oldest === undefined) break
      streamedMessageIds.delete(oldest)
    }
  }

  /** 取走并忘掉该消息的流式标记；只需判定一次，避免长期占着集合 */
  function consumeStreamedMessage(id: string): boolean {
    if (!streamedMessageIds.has(id)) return false
    streamedMessageIds.delete(id)
    return true
  }

  /** 正式消息已上屏：从流式气泡里摘掉它对应的占位文本 */
  function applySegmentDelivered(conversationId: string, message: Message): void {
    const target = streaming.value[conversationId]
    if (!target?.held?.length) return
    const generationId = message.aiGenerationId ?? message.meta?.ai?.generationId ?? null
    if (generationId !== target.generationId) return
    // 语音、图片等非文字段不占切段气泡
    if (message.type !== 'text') return
    markStreamedMessage(message.id)
    target.held = target.held.slice(1)
  }

  function applyServerDone(payload: {
    generationId: string
    conversationId: string
    clientNonce?: string
    cancelled?: boolean
  }, failed = false): boolean {
    const { conversationId, generationId } = payload
    const turn = activeServerTurns.get(conversationId)
    if (turn && payload.clientNonce && payload.clientNonce !== turn.clientNonce) return false
    const target = streaming.value[conversationId]
    if (target && target.generationId !== generationId && (!payload.clientNonce || payload.clientNonce !== turn?.clientNonce)) return false
    if (finishedServerTurns.get(conversationId) === generationId) return false
    finishedServerTurns.set(conversationId, generationId)
    activeServerTurns.delete(conversationId)
    delete stopPending.value[conversationId]
    disarmServerWatchdog(conversationId)
    flushServerDelta(conversationId)
    delete streaming.value[conversationId]
    generating.value[conversationId] = false
    setConnectorLive(conversationId, null)
    setToolLive(conversationId, null)
    if (!failed && !payload.cancelled) void generateSuggestions(conversationId)
    return true
  }

  function applyServerError(payload: {
    generationId: string
    conversationId: string
    message: string
    clientNonce?: string
    messageIds?: string[]
    code?: string
    upstreamStatus?: number
    details?: string
  }): void {
    const turn = activeServerTurns.get(payload.conversationId)
    if (!applyServerDone(payload, true)) return
    const error = {
      code: payload.code ?? ApiErrorCode.UPSTREAM_AI_ERROR,
      message: payload.message,
      upstreamStatus: payload.upstreamStatus,
      details: payload.details,
    }
    lastError.value = error
    lastErrorConversationId.value = payload.conversationId
    if (turn?.userMessageId && !payload.messageIds?.length) {
      failedReplies.value[payload.conversationId] = { userMessageId: turn.userMessageId, error, sceneNote: turn.sceneNote }
    }
  }

  /**
   * 服务端主动起的一轮生成（例如助手回传动作结果后接着回复）。
   * 客户端只负责先把等待态点亮，收尾仍由 ai.done / ai.error 事件驱动。
   */
  function markServerTurn(conversationId: string): void {
    generating.value = { ...generating.value, [conversationId]: true }
    armServerWatchdog(conversationId)
  }

  /* --------------------------- GalGame 快捷回复 --------------------------- */

  /** 每个会话的请求代次：候选被清掉后，迟到的响应不能再塞回界面 */
  const suggestionSeq = new Map<string, number>()

  /** 清掉某会话的候选：用户已经开口、切走会话或关掉开关时调用 */
  function clearSuggestions(conversationId: string): void {
    suggestionSeq.set(conversationId, (suggestionSeq.get(conversationId) ?? 0) + 1)
    if (suggestions.value[conversationId]) {
      const next = { ...suggestions.value }
      delete next[conversationId]
      suggestions.value = next
    }
    if (suggestionLoading.value[conversationId]) {
      const loading = { ...suggestionLoading.value }
      delete loading[conversationId]
      suggestionLoading.value = loading
    }
  }

  /**
   * 按当前对话生成候选。
   * 关掉 GalGame 模式、正在生成回复、已有请求在飞时一律跳过；
   * 失败静默返回空数组，绝不打断正常聊天。
   */
  async function generateSuggestions(conversationId: string): Promise<string[]> {
    if (!conversationId || !galgameEnabled()) return []
    if (generating.value[conversationId] || suggestionLoading.value[conversationId]) return []

    const seq = (suggestionSeq.get(conversationId) ?? 0) + 1
    suggestionSeq.set(conversationId, seq)
    const serverId = currentServerId()
    suggestionLoading.value = { ...suggestionLoading.value, [conversationId]: true }
    try {
      const result = await aiApi.replySuggestions({ conversationId })
      // 切服、清空或用户已经发下一条：这批候选作废
      if (suggestionSeq.get(conversationId) !== seq || currentServerId() !== serverId) return []
      const list = result.suggestions.map((text) => text.trim()).filter((text) => text.length > 0)
      suggestions.value = { ...suggestions.value, [conversationId]: list }
      return list
    } catch {
      return []
    } finally {
      if (suggestionSeq.get(conversationId) === seq) {
        const loading = { ...suggestionLoading.value }
        delete loading[conversationId]
        suggestionLoading.value = loading
      }
    }
  }

  /** 同一句话的重复提交（双击/旧事件处理器）在 700ms 内只放行一次 */
  const recentTurns = new Map<string, { content: string; at: number }>()

  /**
   * 发送一轮 AI 对话：先把用户消息按普通消息发出（保证立刻可见），再由服务端生成。
   * replyTo 让「引用某条消息再提问」成立：消息带上 replyToId，提示词里也带上被引原文。
   * attachments 是随本轮一起发出的图片，由服务端识图后交给模型。
   */
  /** 这个会话绑定的角色与服务商；缺任一项就没法发起生成 */
  async function generationTarget(conversationId: string): Promise<{ persona: AiPersona; provider: AiProvider }> {
    const persona = await resolvePersona(conversationId)
    if (!persona) throw new Error('这个会话没有绑定 AI 角色')
    const provider = providerOf(persona)
    if (!provider) throw new Error('还没有配置 AI 服务商')
    return { persona, provider }
  }

  /**
   * 重新生成一条 AI 回复：服务端把旧回复标成被替换的分支并沿用同一句用户输入，
   * 所以这里既不用重发用户消息，也不用客户端先删旧回复。
   */
  async function regenerate(conversationId: string, messageId: string): Promise<void> {
    const { persona, provider } = await generationTarget(conversationId)
    lastError.value = null
    clearSuggestions(conversationId)
    await generateOnServer(conversationId, persona, provider, '', ulid(), 'regenerate', messageId)
  }

  /** 接着上一条回复往下写：不新增用户消息，只把续写指令交给模型 */
  async function continueTurn(conversationId: string): Promise<void> {
    const { persona, provider } = await generationTarget(conversationId)
    lastError.value = null
    clearSuggestions(conversationId)
    await generateOnServer(conversationId, persona, provider, CONTINUE_INSTRUCTION, ulid(), 'continue')
  }

  async function sendTurn(
    conversationId: string,
    content: string,
    replyTo?: Message | null,
    attachments: AttachmentRef[] = [],
    extraMeta?: MessageMeta,
    onSent?: (message: Message) => void,
    clientNonce?: string,
    sceneNote?: string,
  ): Promise<void> {
    const noteOwner = sceneNote ? auth.draftOwner : null
    const assertNoteOwner = () => {
      if (!sceneNote) return
      const current = auth.draftOwner
      if (!noteOwner || !current || current[0] !== noteOwner[0] || current[1] !== noteOwner[1]) {
        throw new Error('已切换账号或服务端，场外说明未发送')
      }
    }
    assertNoteOwner()
    const now = Date.now()
    const last = recentTurns.get(conversationId)
    if (!clientNonce && last && last.content === content.trim() && now - last.at < 700) return
    recentTurns.set(conversationId, { content: content.trim(), at: now })

    // 用户已经开口，上一轮的候选就该收起来
    clearSuggestions(conversationId)
    lastError.value = null
    const persona = await resolvePersona(conversationId)
    if (!persona) throw new Error('这个会话没有绑定 AI 角色')
    const provider = providerOf(persona)
    if (!provider) throw new Error('还没有配置 AI 服务商')

    // 跨天后第一条消息：先把今天的日程准备好；通用助手没有日程，失败不阻断这轮回复
    if (!persona.isAssistant) await ensureSchedule(persona.id).catch(() => null)

    if (sceneNote) {
      assertNoteOwner()
      try {
        const capability = await aiApi.checkSceneNote(conversationId)
        if (capability?.supported !== true) throw new Error('服务端暂不支持场外说明')
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          throw new Error('服务端暂不支持场外说明，请更新服务端，或移除场外说明后发送')
        }
        throw error
      }
    }
    assertNoteOwner()
    const images = attachments.filter((a) => a.kind === 'image')
    const nonce = clientNonce ?? ulid()
    // clientNonce 必须与下面 generation 用的完全一致：
    // 服务端按 (sender, nonce) 做幂等，两个不同的值会插出第二条同样的用户消息
    const sent = await messages.send({
      conversationId,
      content,
      clientNonce: nonce,
      // 图片消息类型让气泡正常渲染图片；纯文字部分会显示在图下方
      type: images.length > 0 ? 'image' : 'text',
      meta: { ...(extraMeta ?? {}), ...(attachments.length > 0 ? { attachments } : {}), clientNonce: nonce },
      replyToId: replyTo?.id ?? null,
      composerSend: true,
    })
    onSent?.(sent)
    assertNoteOwner()

    await generateOnServer(conversationId, persona, provider, content, nonce, 'reply', undefined, sent.id, false, sceneNote)
  }

  /**
   * 发送一条语音消息并触发 AI 生成。
   * 语音消息本体按普通消息先发（类型 voice + 附件），生成请求正文传空：
   * 服务端在落库前用 ASR 把音频转成正文，生成时直接读库里那条消息的转写。
   */
  async function sendVoiceTurn(
    conversationId: string,
    attachment: AttachmentRef,
    replyTo?: Message | null,
  ): Promise<void> {
    lastError.value = null
    const persona = await resolvePersona(conversationId)
    if (!persona) throw new Error('这个会话没有绑定 AI 角色')
    const provider = providerOf(persona)
    if (!provider) throw new Error('还没有配置 AI 服务商')

    clearSuggestions(conversationId)
    if (!persona.isAssistant) await ensureSchedule(persona.id).catch(() => null)

    const nonce = ulid()
    const sent = await messages.send({
      conversationId,
      content: '',
      clientNonce: nonce,
      type: 'voice',
      meta: { clientNonce: nonce, attachments: [attachment] },
      replyToId: replyTo?.id ?? null,
    })

    await generateOnServer(conversationId, persona, provider, '', nonce, 'reply', undefined, sent.id)
  }

  async function retryFailedReply(conversationId: string, userMessageId: string): Promise<void> {
    const failed = failedReplies.value[conversationId]
    if (!failed || failed.userMessageId !== userMessageId || isGenerating(conversationId)) return
    const { persona, provider } = await generationTarget(conversationId)
    if (failedReplies.value[conversationId] !== failed || isGenerating(conversationId)) return
    lastError.value = null
    clearSuggestions(conversationId)
    await generateOnServer(conversationId, persona, provider, '', ulid(), 'reply', undefined, userMessageId, true, failed.sceneNote)
  }

  return {
    providers,
    personas,
    globalSettings,
    loading,
    loaded,
    streaming,
    generating,
    connectorLive,
    setConnectorLive,
    toolLive,
    toolCategoryLive,
    setToolLive,
    suggestions,
    suggestionLoading,
    lastError,
    lastErrorConversationId,
    failedReplies,
    retryFailedReply,
    stopPending,
    canStopServerTurn,
    stopServerTurn,
    modelsByProvider,
    loadingModels,
    loadModels,
    load,
    reset,
    loadSettings,
    saveSettings,
    upsertLocal,
    applyPersona,
    removeLocal,
    userPersonas,
    assistantPersonaIds,
    personaOf,
    resolvePersona,
    providerOf,
    streamTextOf,
    streamingDisplayText,
    isGenerating,
    sendTurn,
    sendVoiceTurn,
    regenerate,
    continueTurn,
    markServerTurn,
    discardServerStreamText,
    reconcileServerTurns,
    applyServerDelta,
    applyServerSegment,
    applySegmentDelivered,
    consumeStreamedMessage,
    applyServerDone,
    applyServerError,
    generateSuggestions,
    clearSuggestions,
    galgameEnabled,
    sessionModes,
    chatModeOf,
    setChatMode,
    refreshChatModes,
    schedules,
    cachedSchedule,
    ensureSchedule,
    saveScheduleItems,
    estimateTokens,
  }
})
