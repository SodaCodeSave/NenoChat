import type { AiPersona, AiProvider } from '@nenochat/shared'

type ModelPersona = Pick<AiPersona, 'providerId' | 'modelOverride'>
type ModelProvider = Pick<AiProvider, 'id' | 'model'>
type SharedAi = { enabled: boolean; defaultProviderModel?: string | null }
type ChatModel = { label: string; hint?: string; source: 'role' | 'global' | 'shared' | 'unknown' }

/** 普通聊天总是把 providerOf 的 ID 交给生成路由。实际模型是角色覆盖或该服务商主模型。 */
export function describeChatModel(
  persona: ModelPersona | null,
  provider: ModelProvider | null,
  shared: SharedAi | null,
  loading: boolean,
): ChatModel {
  if (loading) return { label: '读取中…', source: 'unknown' }
  if (!shared) return { label: '暂无法确认', source: 'unknown' }
  if (shared.enabled) {
    // 服务器接管服务商；模型覆盖仍由角色决定。老服务端不报告共享主模型时不猜。
    const model = shared.defaultProviderModel ? persona?.modelOverride ?? shared.defaultProviderModel : null
    return model
      ? { label: model, hint: '服务器统一配置', source: 'shared' }
      : { label: '服务器统一配置', source: 'shared' }
  }
  if (!persona || !provider) return { label: '未配置', source: 'unknown' }
  const role = Boolean(persona.modelOverride || persona.providerId === provider.id)
  return {
    label: persona.modelOverride ?? provider.model,
    hint: role ? '角色专用' : '跟随全局 · 默认服务商',
    source: role ? 'role' : 'global',
  }
}
