import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { agentApi, type AgentState } from '@/api/agent'
import { aiApi } from '@/api/ai'
import { AI_PROVIDER_PRESETS, type AiProviderPreset } from '@/config/ai-providers'
import { useAiStore } from './ai'
import { useServersStore } from './servers'

/** 引导步骤：选服务商 → （自定义表单）→ 粘 key → 验证中 */
export type AgentGuideStep = 'pick' | 'custom' | 'key' | 'testing'

/** 用户手动删掉助手会话后不再自动重建，标记只存在本地 */
function dismissedKey(serverId: string): string {
  return `nenochat.agent.dismissed.${serverId}`
}

function readDismissed(serverId: string): boolean {
  if (typeof localStorage === 'undefined') return false
  return localStorage.getItem(dismissedKey(serverId)) === '1'
}

export const useAgentStore = defineStore('agent', () => {
  const servers = useServersStore()

  const conversationId = ref<string | null>(null)
  const personaId = ref('')
  const configured = ref(false)
  const ready = ref(false)
  const dismissed = ref(false)
  const step = ref<AgentGuideStep>('pick')
  const presetId = ref<string | null>(null)
  const custom = ref({ name: '', baseUrl: '', model: '' })
  const testing = ref(false)
  const error = ref<string | null>(null)

  let ensurePromise: Promise<AgentState | null> | null = null

  const preset = computed<AiProviderPreset | null>(
    () => AI_PROVIDER_PRESETS.find((item) => item.id === presetId.value) ?? null,
  )

  /** 当前选中的连接参数：预设直接用，自定义读表单 */
  const target = computed(() => {
    if (preset.value) {
      return {
        name: preset.value.name,
        baseUrl: preset.value.baseUrl,
        model: preset.value.model,
        keyless: Boolean(preset.value.keyless),
      }
    }
    if (custom.value.baseUrl.trim() && custom.value.model.trim()) {
      return {
        name: custom.value.name.trim() || '自定义服务商',
        baseUrl: custom.value.baseUrl.trim(),
        model: custom.value.model.trim(),
        keyless: false,
      }
    }
    return null
  })

  /** 输入框只在需要粘 key 的那一步可用 */
  const inputEnabled = computed(() => step.value === 'key' && Boolean(target.value))

  const placeholder = computed(() => {
    if (step.value === 'testing') return '正在验证…'
    if (step.value === 'key') {
      return target.value?.keyless ? '本地模型不需要密钥，点发送继续' : '粘贴 API Key，回车即验证'
    }
    return '先选一个服务商'
  })

  function isAgentConversation(id: string): boolean {
    return Boolean(conversationId.value) && conversationId.value === id
  }

  function apply(state: AgentState): void {
    conversationId.value = state.conversationId
    personaId.value = state.personaId
    configured.value = state.configured
    if (state.configured) step.value = 'pick'
  }

  /** 登录后调用；失败静默，不影响主流程 */
  async function ensure(): Promise<AgentState | null> {
    if (ensurePromise) return ensurePromise
    ready.value = false
    dismissed.value = readDismissed(servers.currentId ?? '')
    ensurePromise = agentApi
      .ensure()
      .then(({ state }) => {
        apply(state)
        return state
      })
      .catch(() => null)
      .finally(() => {
        ready.value = true
        ensurePromise = null
      })
    return ensurePromise
  }

  /** 还没配好、也没被手动关掉，就该把用户送进助手会话 */
  const shouldGuide = computed(
    () => ready.value && Boolean(conversationId.value) && !configured.value && !dismissed.value,
  )

  function dismiss(): void {
    dismissed.value = true
    const serverId = servers.currentId ?? ''
    if (typeof localStorage !== 'undefined') localStorage.setItem(dismissedKey(serverId), '1')
  }

  /** 用户主动要求重新打开引导（设置里那个入口） */
  function reopen(): void {
    dismissed.value = false
    const serverId = servers.currentId ?? ''
    if (typeof localStorage !== 'undefined') localStorage.removeItem(dismissedKey(serverId))
    if (configured.value) {
      step.value = 'pick'
      error.value = null
    }
  }

  function pickPreset(id: string): void {
    presetId.value = id
    error.value = null
    step.value = 'key'
  }

  function startCustom(): void {
    presetId.value = null
    custom.value = { name: '', baseUrl: '', model: '' }
    step.value = 'custom'
    error.value = null
  }

  function confirmCustom(): void {
    if (!target.value) {
      error.value = 'Base URL 与模型名都要填'
      return
    }
    step.value = 'key'
    error.value = null
  }

  function back(): void {
    step.value = 'pick'
    presetId.value = null
    error.value = null
  }

  function describeFailure(e: unknown): string {
    const message = e instanceof Error ? e.message : '验证失败'
    if (/401|403|unauthorized|invalid.*key|api.?key/i.test(message)) {
      return '这个 Key 没通过验证：检查是否复制完整、是否有该模型的权限'
    }
    if (/timeout|ECONN|fetch|network|ENOTFOUND/i.test(message)) {
      return '连不上这个地址：检查 Base URL，或者本地网络是否能访问该服务'
    }
    return message
  }

  /**
   * 用户把 Key 粘进来：先真发一次请求验证，通过了才落库。
   * 正文永远不会成为消息，Key 只进服务端加密存储。
   */
  async function submitKey(rawKey: string): Promise<boolean> {
    const cfg = target.value
    if (!cfg || testing.value) return false
    const apiKey = rawKey.trim()
    if (!cfg.keyless && !apiKey) {
      error.value = '请粘贴 API Key'
      return false
    }
    step.value = 'testing'
    testing.value = true
    error.value = null
    try {
      await aiApi.testProvider({ baseUrl: cfg.baseUrl, apiKey, model: cfg.model })
      const { provider } = await aiApi.createProvider({
        name: cfg.name,
        baseUrl: cfg.baseUrl,
        model: cfg.model,
        apiKey,
      })
      const { state } = await agentApi.complete({ providerId: provider.id, model: cfg.model })
      apply(state)
      const ai = useAiStore()
      await ai.load(true).catch(() => undefined)
      await ai.loadSettings().catch(() => undefined)
      step.value = 'pick'
      return true
    } catch (e) {
      error.value = describeFailure(e)
      step.value = 'key'
      return false
    } finally {
      testing.value = false
    }
  }

  function reset(): void {
    conversationId.value = null
    personaId.value = ''
    configured.value = false
    ready.value = false
    dismissed.value = false
    step.value = 'pick'
    presetId.value = null
    custom.value = { name: '', baseUrl: '', model: '' }
    testing.value = false
    error.value = null
    ensurePromise = null
  }

  return {
    conversationId,
    personaId,
    configured,
    ready,
    dismissed,
    step,
    presetId,
    preset,
    custom,
    target,
    inputEnabled,
    placeholder,
    testing,
    error,
    shouldGuide,
    ensure,
    dismiss,
    reopen,
    pickPreset,
    startCustom,
    confirmCustom,
    back,
    submitKey,
    isAgentConversation,
    reset,
  }
})
