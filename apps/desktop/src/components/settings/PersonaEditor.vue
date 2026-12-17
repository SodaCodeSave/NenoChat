<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, onMounted, ref, watch } from 'vue'
import type { AiPersona, AiProvider, PersonaRelationship, RelationshipStage } from '@nenochat/shared'
import {
  CHARACTER_CARD_MAX_BYTES,
  PROACTIVE_DEFAULTS,
  RELATIONSHIP_STAGE_LABELS,
  buildCharacterCardV2,
  extractCardJsonFromPng,
  isPngBytes,
  parseCharacterCard,
  parseCharacterCardJson,
  stringifyCharacterCard,
} from '@nenochat/shared'
import AvatarUploader from './AvatarUploader.vue'
import ReferenceImageField from './ReferenceImageField.vue'
import Icon from '@/components/ui/Icon.vue'
import Field from '@/components/ui/form/Field.vue'
import TextInput from '@/components/ui/form/TextInput.vue'
import Textarea from '@/components/ui/form/Textarea.vue'
import Select from '@/components/ui/form/Select.vue'
import Segmented from '@/components/ui/form/Segmented.vue'
import Switch from '@/components/ui/form/Switch.vue'
import NumberInput from '@/components/ui/form/NumberInput.vue'
import Button from '@/components/ui/form/Button.vue'
import Alert from '@/components/ui/form/Alert.vue'
import Dialog from '@/components/ui/form/Dialog.vue'
import PersonaPromptPreview from './PersonaPromptPreview.vue'
import PersonaSection from './PersonaSection.vue'
import { PERSONA_SECTIONS } from './persona-sections'
import { aiApi, type PersonaInput, type PersonaUpgradeResult } from '@/api/ai'
import { uploadFile } from '@/api/files'
import { useAiStore } from '@/stores/ai'
import { useStickersStore } from '@/stores/stickers'
import GlobalModelPicker from './GlobalModelPicker.vue'

const props = defineProps<{
  persona?: AiPersona | null
  providers: AiProvider[]
}>()

const emit = defineEmits<{
  (e: 'saved', persona: AiPersona): void
}>()

const ai = useAiStore()
const stickers = useStickersStore()

onMounted(() => {
  // 表情包分组列表按需拉一次；失败不阻塞表单，只是选不了分组
  void stickers.load().catch(() => undefined)
})

/** 统一选择框选中模型后同时写入服务商与模型覆盖 */
function onModelPick(value: { providerId: string; model: string }): void {
  form.value.providerId = value.providerId || null
  form.value.modelOverride = value.model || null
}

const MAX_INTERESTS = 20
/** 旧版角色卡正文的上限：服务端 card 列按文本处理，超长没有意义 */
const MAX_CARD_CHARS = 8000
/** 提示文案里要展示占位符本身，写死在模板里会被当成插值解析 */
const ORIGINAL_PLACEHOLDER = '{{original}}'

const EMPTY_PROACTIVE = {
  enabled: false,
  triggerMode: PROACTIVE_DEFAULTS.triggerMode as 'idle' | 'chance',
  minIdleHours: PROACTIVE_DEFAULTS.minIdleHours,
  maxPerDay: PROACTIVE_DEFAULTS.maxPerDay,
  chanceUnit: PROACTIVE_DEFAULTS.chanceUnit as 'minute' | 'hour',
  chanceProbability: PROACTIVE_DEFAULTS.chanceProbability,
  chanceCooldownMinutes: PROACTIVE_DEFAULTS.chanceCooldownMinutes,
}

const form = ref<PersonaInput>(emptyForm())
const saving = ref(false)
const error = ref<unknown>(null)
const notice = ref<string | null>(null)
const interestDraft = ref('')
const cardBusy = ref(false)
const previewOpen = ref(false)

const cardInput = ref<HTMLInputElement | null>(null)
const editing = computed(() => Boolean(props.persona?.id))

function emptyForm(): PersonaInput {
  return {
    name: '',
    systemPrompt: '你是用户的朋友，说话自然口语化，句子短，不用 Markdown 标题。',
    avatarUrl: null,
    interests: [],
    description: null,
    personality: null,
    scenario: null,
    appearance: null,
    referenceImageUrl: null,
    creatorNotes: null,
    tags: [],
    systemPromptMode: 'append',
    promptFormat: 'structured',
    speechStyle: null,
    behaviorRules: null,
    exampleMessages: null,
    postHistoryInstructions: null,
    alternateGreetings: [],
    cardSpec: null,
    cardRaw: null,
    card: null,
    cardUrl: null,
    cardFilename: null,
    inContacts: true,
    providerId: null,
    modelOverride: null,
    replyStyle: 'chatty',
    greeting: null,
    stickerPackIds: null,
    relationship: null,
    defaultChatMode: 'daily',
    proactiveMode: 'global',
    proactive: { ...EMPTY_PROACTIVE },
  }
}

function fromPersona(persona: AiPersona | null | undefined): PersonaInput {
  if (!persona) return emptyForm()
  return {
    name: persona.name,
    systemPrompt: persona.systemPrompt,
    avatarUrl: persona.avatarUrl ?? null,
    interests: [...persona.interests],
    description: persona.description ?? null,
    personality: persona.personality ?? null,
    scenario: persona.scenario ?? null,
    appearance: persona.appearance ?? null,
    referenceImageUrl: persona.referenceImageUrl ?? null,
    creatorNotes: persona.creatorNotes ?? null,
    tags: [...(persona.tags ?? [])],
    systemPromptMode: persona.systemPromptMode ?? 'append',
    promptFormat: persona.promptFormat ?? null,
    speechStyle: persona.speechStyle ?? null,
    behaviorRules: persona.behaviorRules ?? null,
    exampleMessages: persona.exampleMessages ?? null,
    postHistoryInstructions: persona.postHistoryInstructions ?? null,
    alternateGreetings: [...(persona.alternateGreetings ?? [])],
    cardSpec: persona.cardSpec ?? null,
    cardRaw: persona.cardRaw ?? null,
    card: persona.card ?? null,
    cardUrl: persona.cardUrl ?? null,
    cardFilename: persona.cardFilename ?? null,
    inContacts: persona.inContacts,
    providerId: persona.providerId ?? null,
    modelOverride: persona.modelOverride ?? null,
    replyStyle: persona.replyStyle,
    greeting: persona.greeting ?? null,
    stickerPackIds: persona.stickerPackIds ? [...persona.stickerPackIds] : null,
    relationship: persona.relationship
      ? { stage: persona.relationship.stage, description: persona.relationship.description }
      : null,
    defaultChatMode: persona.defaultChatMode ?? 'daily',
    proactiveMode: persona.proactiveMode ?? 'global',
    proactive: {
      enabled: persona.proactive.enabled,
      triggerMode: persona.proactive.triggerMode ?? PROACTIVE_DEFAULTS.triggerMode,
      minIdleHours: persona.proactive.minIdleHours,
      maxPerDay: persona.proactive.maxPerDay,
      chanceUnit: persona.proactive.chanceUnit ?? PROACTIVE_DEFAULTS.chanceUnit,
      chanceProbability: persona.proactive.chanceProbability ?? PROACTIVE_DEFAULTS.chanceProbability,
      chanceCooldownMinutes:
        persona.proactive.chanceCooldownMinutes ?? PROACTIVE_DEFAULTS.chanceCooldownMinutes,
      windowStart: persona.proactive.windowStart,
      windowEnd: persona.proactive.windowEnd,
    },
  }
}

/** 表单快照：用来判断有没有未保存的改动，保存成功与切换角色时重置 */
function snapshot(): string {
  return JSON.stringify(form.value)
}

const initialSnapshot = ref('')

watch(
  () => props.persona,
  (persona) => {
    form.value = fromPersona(persona)
    interestDraft.value = ''
    error.value = null
    notice.value = null
    initialSnapshot.value = snapshot()
  },
  { immediate: true },
)

const interests = computed(() => form.value.interests ?? [])
const proactive = computed(() => form.value.proactive ?? { ...EMPTY_PROACTIVE })
const chanceMode = computed(() => (proactive.value.triggerMode ?? 'idle') === 'chance')
const followsGlobal = computed(() => (form.value.proactiveMode ?? 'global') === 'global')
const replacingGlobal = computed(() => (form.value.systemPromptMode ?? 'append') === 'replace')

/* -------------------------- 角色设定格式 -------------------------- */

/** 简介 / 性格 / 场景 有没有内容，决定没存过格式的老角色按哪一版展示 */
const hasStructuredDefinition = computed(() =>
  [form.value.description, form.value.personality, form.value.scenario].some(
    (item) => (item ?? '').trim().length > 0,
  ),
)

/**
 * 当前格式：没存过格式的老角色按内容判断，规则与 Prompt Builder 保持一致。
 * 两份内容都在时，这个值决定谁参与注入，另一份只保留数据。
 */
const promptFormat = computed<'legacy' | 'structured'>(() => {
  const saved = form.value.promptFormat
  if (saved === 'legacy' || saved === 'structured') return saved
  return hasStructuredDefinition.value ? 'structured' : 'legacy'
})

const formatHint = computed(() =>
  promptFormat.value === 'structured'
    ? '按简介 / 性格 / 场景 分层注入，旧版正文已收起。'
    : '整段旧版正文作为角色设定注入，新版字段已收起。',
)

/** 旧版正文的字数：它被收起时用来告诉用户内容还在 */
const cardChars = computed(() => (form.value.card ?? '').trim().length)

/** 旧版格式下「基础设定」只剩头像、名字和兴趣，标题提示跟着改 */
const basicSectionMeta = computed(() => ({
  ...PERSONA_SECTIONS.basic,
  hint: promptFormat.value === 'structured' ? '头像、名字、简介、外貌、兴趣' : '头像、名字、兴趣',
}))

/** 新版格式下不显示旧版正文，标题提示也不再提它 */
const cardSectionMeta = computed(() => ({
  ...PERSONA_SECTIONS.card,
  hint: promptFormat.value === 'legacy' ? '标签、备注与旧版正文' : '标签与备注',
}))

/** 旧版正文或提示词里有可迁移的内容，才允许点「用 AI 迁移」 */
const canUpgrade = computed(() =>
  Boolean(
    (form.value.systemPrompt ?? '').trim() ||
      (form.value.card ?? '').trim() ||
      (form.value.description ?? '').trim() ||
      (form.value.personality ?? '').trim() ||
      (form.value.scenario ?? '').trim(),
  ),
)

function setPromptFormat(next: 'legacy' | 'structured'): void {
  if (next === promptFormat.value) return
  form.value.promptFormat = next
  notice.value =
    next === 'structured'
      ? '已切到新版格式：保存后按简介 / 性格 / 场景注入，旧版正文收起。'
      : '已切到旧版格式：保存后按旧版正文注入，新版字段收起。'
}

const upgrading = ref(false)

/**
 * 把 AI 拆出来的字段写进表单：只覆盖模型确实给了内容的字段，
 * 避免把用户已经写好的东西清空。原文一律留着，保存前都能改。
 */
function applyUpgradeDraft(draft: PersonaUpgradeResult['draft']): void {
  form.value.description = draft.description || form.value.description
  form.value.personality = draft.personality || form.value.personality
  form.value.scenario = draft.scenario || form.value.scenario
  form.value.systemPrompt = draft.systemPrompt || form.value.systemPrompt
  form.value.speechStyle = draft.speechStyle || form.value.speechStyle
  form.value.behaviorRules = draft.behaviorRules || form.value.behaviorRules
  form.value.postHistoryInstructions =
    draft.postHistoryInstructions || form.value.postHistoryInstructions
  form.value.exampleMessages = draft.exampleMessages || form.value.exampleMessages
  form.value.promptFormat = 'structured'
}

/** 拆出来的字段里非空的数量，用来告诉用户实际拿到了什么 */
function filledCount(draft: PersonaUpgradeResult['draft']): number {
  return [
    draft.description,
    draft.personality,
    draft.scenario,
    draft.systemPrompt,
    draft.speechStyle,
    draft.behaviorRules,
  ].filter((item) => item.trim().length > 0).length
}

/**
 * 用 AI 把旧版内容拆成结构化字段。
 * 只回填表单、不落库，原文在保存前一直留在原字段里，用户核对后自己保存。
 */
async function upgradeWithAi(): Promise<void> {
  if (upgrading.value || !canUpgrade.value) return
  upgrading.value = true
  error.value = null
  notice.value = null
  try {
    const result = await aiApi.upgradePrompt({
      personaId: props.persona?.id,
      persona: { ...form.value, cardRaw: undefined },
    })
    applyUpgradeDraft(result.draft)
    notice.value =
      `已用 ${result.model} 拆出 ${filledCount(result.draft)} 个字段，旧版正文仍保留，核对后保存生效。` +
      (result.notes ? ` 模型备注：${result.notes}` : '')
  } catch (e) {
    error.value = e instanceof Error ? e : '迁移失败'
  } finally {
    upgrading.value = false
  }
}

/* --------------------------- 粘贴长文拆分 --------------------------- */

const splitOpen = ref(false)
const splitText = ref('')
const splitBusy = ref(false)
const splitError = ref<unknown>(null)

function openSplit(): void {
  splitText.value = ''
  splitError.value = null
  splitOpen.value = true
}

/**
 * 把粘贴进来的一整段人设交给 AI 拆成新版字段。
 * 用一个只带原文的草稿去拆，不把表单里已有的内容当输入，避免旧值混进拆分结果。
 */
async function splitWithAi(): Promise<void> {
  if (splitBusy.value) return
  const text = splitText.value.trim()
  if (!text) {
    splitError.value = '先粘贴一段角色设定'
    return
  }
  splitBusy.value = true
  splitError.value = null
  error.value = null
  notice.value = null
  try {
    const result = await aiApi.upgradePrompt({
      persona: {
        name: form.value.name.trim() || '角色',
        systemPrompt: '',
        card: text,
        interests: [],
      },
    })
    applyUpgradeDraft(result.draft)
    // 原文留档：新版格式不注入旧版正文，但切回旧版还能看到拆之前的文字
    if (!(form.value.card ?? '').trim()) form.value.card = text
    splitOpen.value = false
    notice.value =
      `已用 ${result.model} 拆出 ${filledCount(result.draft)} 个字段，原文存进了旧版正文，核对后保存生效。` +
      (result.notes ? ` 模型备注：${result.notes}` : '')
  } catch (e) {
    splitError.value = e instanceof Error ? e : '拆分失败'
  } finally {
    splitBusy.value = false
  }
}


const dirty = computed(() => snapshot() !== initialSnapshot.value)
const canSave = computed(() => !saving.value && form.value.name.trim().length > 0)

/** 标签用顿号/逗号分隔的一行文本编辑，避免再搭一套标签组件 */
const tagsText = computed({
  get: () => (form.value.tags ?? []).join('、'),
  set: (value: string) => {
    form.value.tags = value
      .split(/[,，、\s]+/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
      .slice(0, 50)
  },
})

/* --------------------------- 与你的关系 --------------------------- */

/** 关系系统总闸在全局设置里；关掉时提示用户这里的内容不会带进对话 */
const relationshipEnabled = computed(() => ai.globalSettings?.relationshipEnabled !== false)

/** 描述为空也会保留阶段选择；服务端会把空描述规范成「还没建立关系」 */
function setRelationshipStage(stage: string): void {
  form.value.relationship = {
    stage: stage as RelationshipStage,
    description: form.value.relationship?.description ?? '',
  }
}

function setRelationshipDescription(description: string): void {
  form.value.relationship = {
    stage: form.value.relationship?.stage ?? 'stranger',
    description,
  }
}

const relationshipStageOptions = (
  Object.entries(RELATIONSHIP_STAGE_LABELS) as Array<[RelationshipStage, string]>
).map(([value, label]) => ({ value, label }))

/* --------------------------- 表情包授权 --------------------------- */

/** null = 跟随全局；数组 = 白名单（哪怕空数组也代表「一个都不给用」） */
const stickerMode = computed<'global' | 'custom'>(() =>
  form.value.stickerPackIds === null || form.value.stickerPackIds === undefined ? 'global' : 'custom',
)

/** 可勾选的分组：只列图片表情包，emoji 键盘分组对 AI 没有意义 */
const selectablePacks = computed(() => stickers.packs.filter((entry) => entry.pack.kind !== 'emoji'))

function stickerCountOf(packId: string): number {
  return stickers.packs.find((entry) => entry.pack.id === packId)?.stickers.length ?? 0
}

function setStickerMode(mode: 'global' | 'custom'): void {
  if (mode === stickerMode.value) return
  // 切到自选时默认全不勾；切回跟随全局时清掉白名单
  form.value.stickerPackIds = mode === 'custom' ? [] : null
}

function toggleStickerPack(packId: string): void {
  const current = form.value.stickerPackIds ?? []
  form.value.stickerPackIds = current.includes(packId)
    ? current.filter((id) => id !== packId)
    : [...current, packId]
}

/** 配额摘要：-1 表示无上限 */
const describeQuota = (count: number, unit: string): string => (count < 0 ? `不限${unit}` : `每天 ${count} ${unit}`)

/** 跟随全局时把总设置摊开给用户看，免得「为什么它不发」 */
const globalSummary = computed(() => {
  const settings = ai.globalSettings
  if (!settings) return '还没读到全局设置'
  if (!settings.proactiveEnabled && !settings.momentsEnabled) return '全局关掉了自动互动，这个角色不会主动发消息或发动态'
  const quota = settings.maxPerDay < 0 ? '不限条数' : `每天最多 ${settings.maxPerDay} 条`
  const parts = [
    settings.proactiveEnabled
      ? settings.triggerMode === 'chance'
        ? `每${settings.chanceUnit === 'minute' ? '分钟' : '小时'}按概率主动找我，${quota}`
        : `空闲 ${settings.minIdleHours} 小时后主动找我，${quota}`
      : '不主动找我',
    settings.momentsEnabled
      ? `动态：${describeQuota(settings.momentsPostsPerDay, '条动态')} / ${describeQuota(
          settings.momentsCommentsPerDay,
          '条评论',
        )} / ${describeQuota(settings.momentsLikesPerDay, '个赞')}`
      : '不在动态广场活动',
  ]
  return parts.join('；')
})

function setMode(mode: 'global' | 'custom'): void {
  form.value.proactiveMode = mode
}

/** 主动互动参数统一走这里，避免模板里到处展开对象 */
function setProactive(patch: Partial<NonNullable<PersonaInput['proactive']>>): void {
  form.value.proactive = { ...proactive.value, ...patch }
}

/** 概率用百分比展示，内部存 0-1 */
function setChanceProbability(percent: number | null): void {
  const value = Math.min(100, Math.max(0, Math.round(percent ?? 10)))
  setProactive({ chanceProbability: value / 100 })
}

function addInterest(): void {
  const value = interestDraft.value.trim().replace(/[,，]$/, '')
  interestDraft.value = ''
  if (!value) return
  if (interests.value.includes(value)) return
  if (interests.value.length >= MAX_INTERESTS) {
    error.value = `兴趣最多 ${MAX_INTERESTS} 个`
    return
  }
  form.value.interests = [...interests.value, value.slice(0, 24)]
}

function removeInterest(value: string): void {
  form.value.interests = interests.value.filter((item) => item !== value)
}

function onInterestKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' || event.key === ',' || event.key === '，') {
    event.preventDefault()
    addInterest()
  }
  // 退格删掉最后一个标签，输入框空的时候才生效
  if (event.key === 'Backspace' && !interestDraft.value && interests.value.length > 0) {
    form.value.interests = interests.value.slice(0, -1)
  }
}

/* --------------------------- 备用开场白 --------------------------- */

const alternateGreetings = computed(() => form.value.alternateGreetings ?? [])

function addAlternateGreeting(): void {
  form.value.alternateGreetings = [...alternateGreetings.value, '']
}

function setAlternateGreeting(index: number, value: string): void {
  const list = [...alternateGreetings.value]
  list[index] = value
  form.value.alternateGreetings = list
}

function removeAlternateGreeting(index: number): void {
  form.value.alternateGreetings = alternateGreetings.value.filter((_, i) => i !== index)
}

/* --------------------------- 角色卡导入导出 --------------------------- */

/** 结构化导入：V2/V1 角色卡按字段填进表单，原文件只做留档 */
function applyCardDraft(
  draft: ReturnType<typeof parseCharacterCard>,
  file: File,
): void {
  const value = form.value
  value.name = draft.name
  value.systemPrompt = draft.systemPrompt ?? ''
  // SillyTavern 的 system_prompt 是「替换主提示词」的语义，导入后按替换处理
  value.systemPromptMode = draft.systemPrompt ? 'replace' : value.systemPromptMode ?? 'append'
  value.description = draft.description
  value.personality = draft.personality
  value.scenario = draft.scenario
  value.greeting = draft.firstMes
  value.alternateGreetings = [...draft.alternateGreetings]
  value.exampleMessages = draft.mesExample
  value.postHistoryInstructions = draft.postHistoryInstructions
  value.creatorNotes = draft.creatorNotes
  value.tags = [...draft.tags]
  value.cardSpec = 'sillytavern_v2'
  value.cardRaw = JSON.stringify(draft.raw)
  // 角色卡按字段进来，天然就是新版格式
  value.promptFormat = 'structured'
  value.cardFilename = file.name
  // 结构化字段接管设定，旧版自由文本卡不再参与注入，这里清掉避免重复
  value.card = null

  const filled = [
    draft.description ? '角色简介' : '',
    draft.personality ? '性格' : '',
    draft.scenario ? '场景' : '',
    draft.firstMes ? '开场白' : '',
    draft.alternateGreetings.length > 0 ? `备用开场白 ${draft.alternateGreetings.length} 条` : '',
    draft.mesExample ? '示例对话' : '',
    draft.systemPrompt ? '系统提示词' : '',
    draft.postHistoryInstructions ? '历史后指令' : '',
    draft.tags.length > 0 ? `标签 ${draft.tags.length} 个` : '',
  ].filter((item) => item.length > 0)
  notice.value = `已从角色卡填入：${filled.join('、') || '（没有可用的文本字段）'}。检查后保存才会生效。`
  if (draft.missing.length > 0) {
    notice.value += ` 这张卡没有提供：${draft.missing.length} 个字段。`
  }
}

async function importCard(event: Event): Promise<void> {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  target.value = ''
  if (!file) return

  if (file.size > CHARACTER_CARD_MAX_BYTES) {
    error.value = '角色卡文件太大（上限 4MB）'
    return
  }

  error.value = null
  notice.value = null
  cardBusy.value = true
  try {
    const isPng = /\.png$/i.test(file.name)
    const isJson = /\.json$/i.test(file.name)

    if (isPng || isJson) {
      // 结构化角色卡：PNG 从 chara 分块取 JSON，JSON 直接解析
      const bytes = new Uint8Array(await file.arrayBuffer())
      const draft = isPng
        ? parseCharacterCard(extractCardJsonFromPng(bytes))
        : parseCharacterCardJson(new TextDecoder().decode(bytes))
      applyCardDraft(draft, file)
      // 原文件留档，换设备也能回下载
      try {
        const attachment = await uploadFile(file, { kind: 'file' })
        form.value.cardUrl = attachment.url
      } catch {
        /* 留档失败不影响使用 */
      }
      return
    }

    // 旧版自由文本卡（.md / .txt）：原文进角色卡字段，行为与改造前一致
    const text = await file.text()
    form.value.card = text.slice(0, MAX_CARD_CHARS)
    form.value.cardFilename = file.name
    form.value.cardSpec = null
    form.value.cardRaw = null
    // 整段正文只在旧版格式下参与注入：还没填过结构化字段就自动切过去，
    // 已经写过新版内容时保持原格式，并说清楚正文收在哪
    if (!hasStructuredDefinition.value) {
      form.value.promptFormat = 'legacy'
      notice.value = '已存成旧版正文并切到旧版格式；想拆成新版字段，点下面的「用 AI 迁移」按钮。'
    } else if (promptFormat.value === 'structured') {
      notice.value = '已存成旧版正文；当前是新版格式，切到旧版可以查看和编辑。'
    }
    try {
      const attachment = await uploadFile(file, { kind: 'file' })
      form.value.cardUrl = attachment.url
    } catch {
      // 留档失败不影响使用，正文已经拿到
    }
  } catch (e) {
    error.value = e instanceof Error ? e : '导入失败'
  } finally {
    cardBusy.value = false
  }
}

/** 导出成 SillyTavern V2 角色卡：以当前表单为准，未建模字段从导入时的原始卡继承 */
function exportCard(): void {
  const value = form.value
  const card = buildCharacterCardV2({
    name: value.name.trim() || '未命名角色',
    description: value.description,
    personality: value.personality,
    scenario: value.scenario,
    firstMes: value.greeting,
    alternateGreetings: value.alternateGreetings,
    mesExample: value.exampleMessages,
    systemPrompt: value.systemPrompt,
    postHistoryInstructions: value.postHistoryInstructions,
    creatorNotes: value.creatorNotes,
    tags: value.tags,
    cardRaw: value.cardRaw,
  })
  const blob = new Blob([stringifyCharacterCard(card)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${(value.name.trim() || 'character').replace(/[\\/:*?"<>|]/g, '_')}.json`
  anchor.click()
  URL.revokeObjectURL(url)
}

function clearCard(): void {
  form.value.card = null
  form.value.cardUrl = null
  form.value.cardFilename = null
}

async function save(): Promise<void> {
  if (!form.value.name.trim()) {
    error.value = '给角色起个名字'
    return
  }
  saving.value = true
  error.value = null
  try {
    const payload: PersonaInput = {
      ...form.value,
      name: form.value.name.trim(),
      // 空提示词是合法状态：运行时用全局提示词，不再强行塞一句默认值
      systemPrompt: form.value.systemPrompt.trim(),
      interests: interests.value,
      alternateGreetings: alternateGreetings.value
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
      greeting: form.value.greeting?.trim() ? form.value.greeting : null,
      providerId: form.value.providerId || props.providers[0]?.id || null,
    }
    const result = props.persona?.id
      ? await aiApi.updatePersona(props.persona.id, payload)
      : await aiApi.createPersona(payload)
    // 保存成功后当前草稿就是基线，未保存标记随之消失
    initialSnapshot.value = snapshot()
    emit('saved', result.persona)
  } catch (e) {
    error.value = e instanceof Error ? e : '保存失败'
  } finally {
    saving.value = false
  }
}

function openPreview(): void {
  previewOpen.value = true
}

defineExpose({ save, saving, dirty, canSave, editing, openPreview })
</script>

<template>
  <div class="space-y-8">
    <Alert v-if="error" tone="danger"><ErrorText :error="error" /></Alert>
    <Alert v-if="notice" tone="info">{{ notice }}</Alert>

    <div class="space-y-2 rounded-xl border border-line bg-surface-2/50 px-3 py-2.5">
      <div class="flex flex-wrap items-center gap-1.5">
        <Button
          icon="image"
          size="sm"
          :loading="cardBusy"
          :disabled="cardBusy"
          @click="cardInput?.click()"
        >
          {{ cardBusy ? '导入中…' : '导入角色卡' }}
        </Button>
        <Button icon="sparkles" size="sm" variant="ghost" :disabled="cardBusy" @click="openSplit">
          粘贴长文拆分
        </Button>
        <Button icon="copy" size="sm" variant="ghost" @click="exportCard">导出角色卡</Button>
        <span v-if="form.cardFilename" class="min-w-0 max-w-[220px] truncate text-[11px] text-muted">
          {{ form.cardFilename }}
        </span>
        <input
          ref="cardInput"
          type="file"
          accept=".json,.png,.md,.txt"
          class="hidden"
          @change="importCard"
        />
      </div>
      <p class="text-[11px] leading-relaxed text-muted">
        .json / .png 角色卡按字段直接填进新版设定；.md / .txt 原文存成旧版正文。
        手上只有一大段人设文字时，用「粘贴长文拆分」交给 AI 分好类再核对。
      </p>
    </div>

    <PersonaSection :meta="basicSectionMeta">
      <div class="flex items-start gap-3.5">
        <AvatarUploader
          :src="form.avatarUrl ?? null"
          :name="form.name || '新角色'"
          :size="56"
          hint="角色头像"
          @uploaded="form.avatarUrl = $event"
        />
        <div class="min-w-0 flex-1 space-y-3">
          <Field label="名称" for-id="persona-name" hint="消息列表与通讯录里显示的名字">
            <TextInput
              id="persona-name"
              v-model="form.name"
              placeholder="角色名，如 小禾"
              maxlength="32"
            />
          </Field>
          <div class="flex items-center justify-between gap-3">
            <span class="text-[12px] text-muted">显示在通讯录的「AI 角色」分组</span>
            <Switch
              size="sm"
              :model-value="form.inContacts ?? true"
              aria-label="显示在通讯录"
              @update:model-value="form.inContacts = $event"
            />
          </div>
        </div>
      </div>

      <div class="rounded-lg border border-line bg-surface-2/50 px-2.5 py-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="min-w-0">
            <span class="text-[12px] font-medium text-text">角色设定格式</span>
            <p class="mt-0.5 text-[11px] leading-relaxed text-muted">{{ formatHint }}</p>
          </div>
          <Segmented
            :model-value="promptFormat"
            size="sm"
            :options="[
              { value: 'structured', label: '新版' },
              { value: 'legacy', label: '旧版' },
            ]"
            aria-label="角色设定格式"
            @update:model-value="setPromptFormat($event as 'legacy' | 'structured')"
          />
        </div>

        <p
          v-if="promptFormat === 'legacy' && hasStructuredDefinition"
          class="animate-rise-in mt-2 text-[11px] leading-relaxed text-muted"
        >
          简介 / 性格 / 场景 里已有内容，只是收起来了；切回新版就能继续编辑。
        </p>

        <div
          v-if="promptFormat === 'legacy'"
          class="animate-rise-in mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2"
        >
          <span class="text-[11px] leading-relaxed text-muted">
            旧版内容可以交给 AI 拆成新版字段，原文在保存前不会变。
          </span>
          <Button icon="sparkles"
            size="sm"
            :loading="upgrading"
            :disabled="upgrading || !canUpgrade"
            @click="upgradeWithAi"
          >
            {{ upgrading ? '迁移中…' : '用 AI 迁移到新版' }}
          </Button>
        </div>
      </div>

      <template v-if="promptFormat === 'structured'">
        <Field label="角色简介" for-id="persona-description" hint="背景、外貌、身份、经历">
          <Textarea
            id="persona-description"
            :model-value="form.description ?? ''"
            :rows="4"
            placeholder="她是谁、从哪来、过着什么样的生活……"
            @update:model-value="form.description = $event"
          />
        </Field>

        <Field
          label="外貌特征"
          for-id="persona-appearance"
          hint="只供生图工具按需使用，不会进入日常聊天提示词"
        >
          <Textarea
            id="persona-appearance"
            :model-value="form.appearance ?? ''"
            :rows="3"
            placeholder="发色、瞳色、发型、身形、常穿的衣服……"
            @update:model-value="form.appearance = $event"
          />
        </Field>

        <Field
          label="参考图"
          for-id="persona-reference-image"
          hint="生图方式同时受「设置 · 图像生成 · 允许生图携带角色外貌」控制"
        >
          <ReferenceImageField
            :src="form.referenceImageUrl ?? null"
            @change="form.referenceImageUrl = $event"
          />
        </Field>

        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="性格" for-id="persona-personality">
            <Textarea
              id="persona-personality"
              :model-value="form.personality ?? ''"
              :rows="3"
              placeholder="慢热、话少、爱观察"
              @update:model-value="form.personality = $event"
            />
          </Field>
          <Field label="当前场景" for-id="persona-scenario">
            <Textarea
              id="persona-scenario"
              :model-value="form.scenario ?? ''"
              :rows="3"
              placeholder="你们现在处在什么情境里"
              @update:model-value="form.scenario = $event"
            />
          </Field>
        </div>
      </template>

      <div>
        <span class="mb-1 block text-[12px] font-medium text-muted">
          兴趣 <span class="text-muted/70">（回车或逗号添加，最多 {{ MAX_INTERESTS }} 个）</span>
        </span>
        <div
          class="flex flex-wrap items-center gap-1 rounded-lg border border-transparent bg-surface-2 px-2 py-1.5"
        >
          <span
            v-for="(item, index) in interests"
            :key="item"
            class="stagger-rise flex items-center gap-1 rounded-md bg-accent/12 px-1.5 py-0.5 text-[12px] text-accent"
            :style="{ '--i': index }"
          >
            {{ item }}
            <button type="button" class="press text-accent/70 hover:text-accent" @click="removeInterest(item)">
              <Icon name="close" :size="10" />
            </button>
          </span>
          <input
            v-model="interestDraft"
            placeholder="例如：独立音乐、深夜写代码"
            class="h-6 min-w-[120px] flex-1 bg-transparent text-[12px] outline-none"
            @keydown="onInterestKeydown"
            @blur="addInterest"
          />
        </div>
      </div>
    </PersonaSection>

    <PersonaSection :meta="PERSONA_SECTIONS.prompt">
      <Field
        label="系统提示词"
        for-id="persona-prompt"
        hint="规定 AI 怎么演这个角色；留空则只使用全局提示词"
      >
        <Textarea
          id="persona-prompt"
          v-model="form.systemPrompt"
          :rows="5"
          mono
          placeholder="例如：说话简短，别用书面语"
        />
      </Field>

      <div>
        <Segmented
          :model-value="form.systemPromptMode ?? 'append'"
          full
          size="sm"
          :options="[
            { value: 'append', label: '追加在全局提示词之后' },
            { value: 'replace', label: '替换全局提示词' },
          ]"
          aria-label="系统提示词注入方式"
          @update:model-value="form.systemPromptMode = $event as 'append' | 'replace'"
        />
        <p class="mt-1.5 text-[11px] leading-relaxed text-muted">
          <template v-if="replacingGlobal">
            替换后平台规则不再发给模型，只保留这段提示词。
          </template>
          <template v-else>
            全局提示词在前，这段追加在后。
          </template>
          写 <code class="rounded bg-surface-3 px-1">{{ ORIGINAL_PLACEHOLDER }}</code> 可以把全局提示词插到指定位置。
        </p>
      </div>
    </PersonaSection>

    <PersonaSection :meta="PERSONA_SECTIONS.voice">
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="说话风格" for-id="persona-speech" hint="NenoChat 扩展，不写进角色卡">
          <Textarea
            id="persona-speech"
            :model-value="form.speechStyle ?? ''"
            :rows="3"
            placeholder="短句，偶尔只回一个「嗯」"
            @update:model-value="form.speechStyle = $event"
          />
        </Field>
        <Field label="行为规则" for-id="persona-rules">
          <Textarea
            id="persona-rules"
            :model-value="form.behaviorRules ?? ''"
            :rows="3"
            placeholder="不主动打听隐私；被问到不知道的事就直接说不知道"
            @update:model-value="form.behaviorRules = $event"
          />
        </Field>
      </div>

      <Field
        label="示例对话"
        for-id="persona-example"
        optional
        :hint="'原文照搬自角色卡，只替换 {{user}} / {{char}}'"
      >
        <Textarea
          id="persona-example"
          :model-value="form.exampleMessages ?? ''"
          :rows="5"
          mono
          :placeholder="'<START> 之后按「{{user}}: …」「{{char}}: …」逐行写'"
          @update:model-value="form.exampleMessages = $event"
        />
      </Field>

      <Field
        label="历史后指令"
        for-id="persona-post-history"
        optional
        hint="排在聊天历史之后，本轮生成前最后一段约束"
      >
        <Textarea
          id="persona-post-history"
          :model-value="form.postHistoryInstructions ?? ''"
          :rows="3"
          placeholder="保持克制，回复不超过两句话"
          @update:model-value="form.postHistoryInstructions = $event"
        />
      </Field>
    </PersonaSection>

    <PersonaSection :meta="PERSONA_SECTIONS.greeting">
      <Field label="开场白" for-id="persona-greeting" hint="新会话的第一句，只在首次建会话时发一次">
        <Textarea
          id="persona-greeting"
          :model-value="form.greeting ?? ''"
          :rows="2"
          :resize="false"
          placeholder="比如：你来啦，今天想聊点什么？"
          @update:model-value="form.greeting = $event"
        />
      </Field>

      <div>
        <div class="mb-1.5 flex items-center justify-between">
          <span class="text-[12px] font-medium text-muted">备用开场白</span>
          <Button size="sm" variant="ghost" icon="plus" @click="addAlternateGreeting">添加</Button>
        </div>
        <p v-if="alternateGreetings.length === 0" class="text-[11px] text-muted">
          还没有备用开场白。角色卡导入时会自动带过来。
        </p>
        <div v-else class="space-y-1.5">
          <div v-for="(item, index) in alternateGreetings" :key="index" class="flex items-start gap-1.5">
            <Textarea
              class="min-w-0 flex-1"
              :model-value="item"
              :rows="2"
              :resize="false"
              :placeholder="`第 ${index + 1} 条备用开场白`"
              @update:model-value="setAlternateGreeting(index, $event)"
            />
            <Button
              variant="ghost"
              size="sm"
              icon="trash"
              title="删除这条开场白"
              @click="removeAlternateGreeting(index)"
            />
          </div>
        </div>
      </div>
    </PersonaSection>

    <PersonaSection :meta="cardSectionMeta">
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="角色标签" for-id="persona-tags" hint="仅作分类，不注入模型">
          <TextInput id="persona-tags" v-model="tagsText" placeholder="治愈、日常" />
        </Field>
        <Field label="创作者备注" for-id="persona-creator-notes" optional hint="只给自己看，不注入模型">
          <TextInput
            id="persona-creator-notes"
            :model-value="form.creatorNotes ?? ''"
            placeholder="出处、注意事项"
            @update:model-value="form.creatorNotes = $event"
          />
        </Field>
      </div>

      <!-- 旧版正文只在旧版格式下出现：新版格式下它不参与注入，也没有可编辑的必要 -->
      <div v-if="promptFormat === 'legacy'">
        <div class="mb-1.5 flex items-center justify-between gap-2">
          <span class="text-[12px] font-medium text-muted">旧版正文</span>
          <Button icon="trash"
            v-if="form.card"
            variant="ghost"
            size="sm"
            class="hover:!bg-danger/10 hover:!text-danger"
            @click="clearCard"
          >
            清空
          </Button>
        </div>
        <Textarea
          :model-value="form.card ?? ''"
          :rows="6"
          placeholder="旧版长文本设定：世界观、经历、说话习惯……"
          @update:model-value="form.card = $event"
        />
        <p class="mt-1.5 text-[11px] leading-relaxed text-muted">
          当前按旧版格式注入这一段。想拆成结构化字段，可以在「基础设定 → 角色设定格式」用 AI 迁移。
        </p>
      </div>

      <div
        v-else-if="cardChars > 0"
        class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface-2/50 px-2.5 py-2"
      >
        <p class="min-w-0 text-[11px] leading-relaxed text-muted">
          旧版正文里还有 {{ cardChars }} 字内容，新版格式不注入它。
        </p>
        <div class="flex shrink-0 items-center gap-1">
          <Button icon="edit" size="sm" variant="ghost" @click="setPromptFormat('legacy')">
            切到旧版编辑
          </Button>
          <Button icon="trash"
            variant="ghost"
            size="sm"
            class="hover:!bg-danger/10 hover:!text-danger"
            @click="clearCard"
          >
            清空
          </Button>
        </div>
      </div>

      <p v-else class="text-[11px] leading-relaxed text-muted">
        旧版正文已收起，切到旧版格式才会显示并参与提示词。
      </p>
    </PersonaSection>

    <PersonaSection :meta="PERSONA_SECTIONS.model">
      <p v-if="providers.length === 0" class="text-[11px] leading-relaxed text-muted">
        还没有 AI 服务商：角色可以先建好，但要去「设置 → AI 模型」加上服务商它才会回消息。
      </p>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="回复风格">
          <Select
            :model-value="form.replyStyle ?? 'chatty'"
            :options="[
              { value: 'chatty', label: '闲聊（分条较多）' },
              { value: 'concise', label: '简洁（分条较少）' },
              { value: 'narrative', label: '叙述（长段落）' },
            ]"
            @update:model-value="
              (value) => (form.replyStyle = value as 'chatty' | 'concise' | 'narrative')
            "
          />
        </Field>
        <Field label="新会话默认模式" hint="只决定新建会话时的初始模式，已有会话各自独立">
          <Select
            :model-value="form.defaultChatMode ?? 'daily'"
            :options="[
              { value: 'daily', label: '日常对话' },
              { value: 'roleplay', label: '场景扮演' },
            ]"
            @update:model-value="(value) => (form.defaultChatMode = value as 'daily' | 'roleplay')"
          />
        </Field>
      </div>

      <Field label="模型覆盖" for-id="persona-model" optional hint="留空则跟随全局默认模型">
        <GlobalModelPicker
          id="persona-model"
          :model-value="form.modelOverride ?? ''"
          :provider-id="form.providerId ?? ''"
          :providers="providers"
          :models-by-provider="ai.modelsByProvider"
          allow-none
          none-label="跟随默认模型"
          placeholder="搜索或选择模型"
          @select="onModelPick"
        />
      </Field>
    </PersonaSection>

    <PersonaSection :meta="PERSONA_SECTIONS.interaction">
      <div class="space-y-2.5">
        <div class="flex items-center justify-between gap-3">
          <span class="text-[12px] font-medium text-text">可用表情包</span>
          <Segmented
            :model-value="stickerMode"
            size="sm"
            :options="[
              { value: 'global', label: '跟随全局' },
              { value: 'custom', label: '自选分组' },
            ]"
            aria-label="表情包授权来源"
            @update:model-value="setStickerMode($event as 'global' | 'custom')"
          />
        </div>

        <p v-if="stickerMode === 'global'" class="text-[11px] leading-relaxed text-muted">
          使用所有打开了「允许 AI 使用」开关的分组。想按角色区分就切到「自选分组」。
        </p>

        <template v-else>
          <p v-if="selectablePacks.length === 0" class="text-[12px] text-muted">
            还没有图片表情包，先到 设置 → 表情包 里建一个。
          </p>
          <div v-else class="grid grid-cols-1 gap-0.5 rounded-lg bg-surface-2 p-1 sm:grid-cols-2">
            <label
              v-for="entry in selectablePacks"
              :key="entry.pack.id"
              class="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 hover:bg-surface-3/60"
            >
              <input
                type="checkbox"
                class="accent-accent"
                :checked="(form.stickerPackIds ?? []).includes(entry.pack.id)"
                @change="toggleStickerPack(entry.pack.id)"
              />
              <span class="min-w-0 flex-1 truncate text-[12px] text-text">{{ entry.pack.name }}</span>
              <span class="shrink-0 text-[11px] text-muted">{{ stickerCountOf(entry.pack.id) }} 张</span>
              <span
                v-if="!entry.pack.allowAi"
                class="shrink-0 rounded bg-danger/10 px-1 py-0.5 text-[10px] text-danger"
                title="该分组没有打开「允许 AI 使用」，里面的表情不会出现在清单里"
              >
                未授权 AI
              </span>
            </label>
          </div>
          <p class="text-[11px] leading-relaxed text-muted">
            只有勾选分组里带情绪标签的表情会进入 AI 的清单；分组本身仍需打开「允许 AI 使用」。
          </p>
        </template>
      </div>

      <div class="space-y-2.5">
        <div class="flex items-center justify-between gap-3">
          <span class="text-[12px] font-medium text-text">主动消息</span>
          <Segmented
            :model-value="form.proactiveMode ?? 'global'"
            size="sm"
            :options="[
              { value: 'global', label: '跟随全局' },
              { value: 'custom', label: '单独设置' },
            ]"
            aria-label="主动消息来源"
            @update:model-value="setMode($event as 'global' | 'custom')"
          />
        </div>

        <template v-if="followsGlobal">
          <p class="text-[12px] leading-relaxed text-muted">{{ globalSummary }}</p>
          <p class="text-[11px] leading-relaxed text-muted">
            想改这些就切到「单独设置」，或者在设置里调整全局默认值。
          </p>
        </template>

        <template v-else>
          <div class="flex items-center justify-between gap-3 rounded-lg bg-surface-2 px-2.5 py-2">
            <span class="text-[12px] text-text">允许主动找我</span>
            <Switch
              size="sm"
              :model-value="proactive.enabled"
              aria-label="允许主动找我"
              @update:model-value="setProactive({ enabled: $event })"
            />
          </div>

          <div v-if="proactive.enabled" class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <Field label="触发方式">
              <Select
                :model-value="proactive.triggerMode ?? 'idle'"
                :options="[
                  { value: 'idle', label: '空闲几小时后找' },
                  { value: 'chance', label: '定时随机找话题' },
                ]"
                @update:model-value="setProactive({ triggerMode: $event as 'idle' | 'chance' })"
              />
            </Field>
            <Field label="每天最多几条">
              <div class="flex items-center gap-2">
                <NumberInput
                  class="min-w-0 flex-1"
                  :model-value="proactive.maxPerDay"
                  :min="0"
                  :max="998"
                  :disabled="proactive.maxPerDay < 0"
                  @update:model-value="setProactive({ maxPerDay: $event ?? 0 })"
                />
                <label class="flex shrink-0 items-center gap-1.5 text-[11px] text-muted">
                  <Switch
                    size="sm"
                    :model-value="proactive.maxPerDay < 0"
                    aria-label="主动消息无上限"
                    @update:model-value="setProactive({ maxPerDay: $event ? -1 : 1 })"
                  />
                  无上限
                </label>
              </div>
            </Field>

            <template v-if="(proactive.triggerMode ?? 'idle') === 'idle'">
              <Field label="空闲多久后找">
                <NumberInput
                  :model-value="proactive.minIdleHours"
                  :min="0"
                  :max="720"
                  suffix="小时"
                  @update:model-value="setProactive({ minIdleHours: $event ?? 0 })"
                />
              </Field>
            </template>
            <template v-else>
              <Field label="掷骰间隔">
                <Select
                  :model-value="proactive.chanceUnit ?? 'hour'"
                  :options="[
                    { value: 'minute', label: '每分钟' },
                    { value: 'hour', label: '每小时' },
                  ]"
                  @update:model-value="setProactive({ chanceUnit: $event as 'minute' | 'hour' })"
                />
              </Field>
              <Field label="每次触发概率">
                <NumberInput
                  :model-value="Math.round((proactive.chanceProbability ?? 0.1) * 100)"
                  :min="0"
                  :max="100"
                  suffix="%"
                  @update:model-value="setChanceProbability"
                />
              </Field>
              <Field label="两条之间最少间隔">
                <NumberInput
                  :model-value="proactive.chanceCooldownMinutes"
                  :min="0"
                  :max="1440"
                  suffix="分钟"
                  @update:model-value="setProactive({ chanceCooldownMinutes: $event ?? 0 })"
                />
              </Field>
            </template>

            <Field label="免打扰开始" hint="可跨零点">
              <TextInput
                type="time"
                :model-value="proactive.windowStart ?? ''"
                @change="setProactive({ windowStart: ($event.target as HTMLInputElement).value })"
              />
            </Field>
            <Field label="免打扰结束">
              <TextInput
                type="time"
                :model-value="proactive.windowEnd ?? ''"
                @change="setProactive({ windowEnd: ($event.target as HTMLInputElement).value })"
              />
            </Field>
          </div>

          <p v-if="proactive.enabled && chanceMode" class="text-[11px] leading-relaxed text-muted">
            每个间隔掷一次骰子，中了就主动找话题；实际频次还受每日上限与免打扰约束。
          </p>

          <p class="text-[11px] leading-relaxed text-muted">
            密钥存在服务端时，即使你没开客户端也会按兴趣与角色设定主动发消息；密钥存在本机时，仅在客户端在线时触发。
            动态广场的活动仍然按全局额度来。
          </p>
        </template>
      </div>

      <div class="space-y-2.5">
        <div class="flex items-center justify-between gap-3">
          <span class="text-[12px] font-medium text-text">与你的关系</span>
          <span v-if="!relationshipEnabled" class="text-[11px] text-muted">关系系统已关闭</span>
        </div>

        <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <Field label="阶段">
            <Select
              :model-value="form.relationship?.stage ?? 'stranger'"
              :options="relationshipStageOptions"
              aria-label="关系阶段"
              @update:model-value="setRelationshipStage(String($event))"
            />
          </Field>
          <Field
            label="描述"
            for-id="persona-relationship"
            hint="总结记忆时 AI 会自动更新，也可以直接改"
          >
            <Textarea
              id="persona-relationship"
              :model-value="form.relationship?.description ?? ''"
              :rows="2"
              placeholder="你们现在是什么关系、最近怎么相处的……"
              @update:model-value="setRelationshipDescription($event)"
            />
          </Field>
        </div>

        <p v-if="!relationshipEnabled" class="text-[11px] leading-relaxed text-muted">
          总开关在 设置 → 角色与互动；关闭时 AI 不会自动总结关系，这里填的内容也不会带进对话。
        </p>
      </div>
    </PersonaSection>

    <PersonaPromptPreview
      v-model:open="previewOpen"
      :persona="form"
      :persona-id="props.persona?.id ?? null"
    />

    <Dialog
      v-model:open="splitOpen"
      title="粘贴角色设定，交给 AI 拆分"
      description="把整段人设文字丢进来，AI 会按简介 / 性格 / 场景 / 提示词等字段分好类，填进表单后你再核对。"
      width="lg"
      :dismissible="!splitBusy"
    >
      <Textarea
        v-model="splitText"
        :rows="12"
        :maxlength="MAX_CARD_CHARS"
        placeholder="例如：名字叫小禾，二十岁出头的花店主理人。性格慢热，话不多，习惯先观察再说……（世界观、经历、说话习惯一起贴进来也行）"
      />
      <p class="mt-1.5 text-[11px] leading-relaxed text-muted">
        最多 {{ MAX_CARD_CHARS }} 字，原文会存进旧版正文留档，新版字段由 AI 填。
      </p>
      <p v-if="splitError" class="mt-2 text-[12px] text-danger"><ErrorText :error="splitError" /></p>

      <template #footer>
        <Button variant="ghost" icon="close" :disabled="splitBusy" @click="splitOpen = false">
          取消
        </Button>
        <Button
          icon="sparkles"
          :loading="splitBusy"
          :disabled="splitBusy || !splitText.trim()"
          @click="splitWithAi"
        >
          {{ splitBusy ? '拆分中…' : 'AI 拆分' }}
        </Button>
      </template>
    </Dialog>
  </div>
</template>
