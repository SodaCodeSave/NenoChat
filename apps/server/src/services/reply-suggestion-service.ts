import {
  buildReplySuggestionsPrompt,
  parseReplySuggestions,
  pickDistinctSuggestions,
  REPLY_SUGGESTION_DEFAULTS,
} from '@nenochat/shared'
import type { DB } from '../db'
import { one } from '../db'
import * as aiRepo from '../db/repo/ai'
import * as conversationsRepo from '../db/repo/conversations'
import * as messagesRepo from '../db/repo/messages'
import { isRoleplayEnabled } from '../db/repo/settings'
import { err } from '../util/errors'
import { callUpstream, isModelEnabled, withProviderKey } from './ai-service'

/** 第一次向模型要几条；去重后通常还能剩 3 条以上 */
const ASK_COUNT = 3
/** 补足时最多再要几条 */
const TOPUP_COUNT = 4
/** 历史正文给模型的截断长度，长消息不需要全文 */
const HISTORY_CLIP = 200

/**
 * 角色当前实际使用的服务商，与日程生成保持同一套解析顺序：
 * 共享模式一律服务器供应商，否则 角色指定 → 默认服务商 → 最早创建的那个。
 */
async function resolveProvider(db: DB, persona: aiRepo.PersonaRow) {
  if (await aiRepo.isSharedModeEnabled(db)) {
    return await aiRepo.defaultProvider(db, aiRepo.SYSTEM_AI_OWNER_ID)
  }
  if (persona.provider_id) {
    const explicit = await aiRepo.findProvider(db, persona.provider_id)
    if (explicit) return explicit
  }
  return (
    (await aiRepo.defaultProvider(db, persona.owner_id)) ??
    (await aiRepo.listProviders(db, persona.owner_id))[0]
  )
}

/** 最近几条对话：只保留能当作语境的消息，图片与表情占位成文字 */
async function loadTurns(db: DB, conversationId: string) {
  const rows = await messagesRepo.page(db, {
    conversationId,
    limit: REPLY_SUGGESTION_DEFAULTS.historyMessages,
    before: null,
    after: null,
  })
  // page 返回倒序，翻回正序才能让模型看到对话走向
  return rows
    .reverse()
    .map(messagesRepo.mapMessage)
    .filter((message) => !message.deletedAt && message.type !== 'system')
    .map((message) => {
      const content = message.content.trim().slice(0, HISTORY_CLIP)
      const placeholder =
        message.type === 'image' ? '[图片]' : message.type === 'sticker' ? '[表情]' : ''
      return {
        role: message.senderType === 'user' ? ('user' as const) : ('assistant' as const),
        content: content || placeholder,
      }
    })
    .filter((turn) => turn.content.length > 0)
}

/**
 * 生成「用户下一句可以说的话」。
 * 开关关闭、会话不属于该用户或上游失败都会抛错/返回空数组，
 * 调用方（前端）据此决定是否渲染候选区，不影响正常聊天。
 */
export async function generateReplySuggestions(
  db: DB,
  input: { userId: string; conversationId: string; exclude?: string[] },
): Promise<string[]> {
  const conversation = await conversationsRepo.findById(db, input.conversationId)
  if (!conversation || conversation.type !== 'ai') throw err.notFound('AI 会话不存在')
  if (conversation.ai_owner_user_id !== input.userId) throw err.forbidden('无权访问该 AI 会话')

  // 服务端再判一次开关：客户端关掉之后迟到的请求不应该继续烧钱
  const settings = await aiRepo.readGlobalSettings(db, input.userId)
  if (!settings.galgameEnabled) return []
  // GalGame 候选是扮演体验的一部分：扮演关掉后这个能力整体停用
  if (!(await isRoleplayEnabled(db, input.userId))) return []

  const personaId = conversation.ai_persona_id
  if (!personaId) return []
  const persona = await aiRepo.findPersona(db, personaId)
  if (!persona) return []
  // 通用助手是 Agent 模式的独立对话对象，不参与角色扮演的快捷回复候选
  if (persona.is_assistant === 1) return []

  const provider = await resolveProvider(db, persona)
  if (!provider) throw err.validation('请先配置 AI 服务商')

  const model = persona.model_override ?? provider.model
  if (!isModelEnabled(provider, model)) {
    throw err.validation(`模型 ${model} 已在 AI 设置里停用，请改用其它模型`)
  }

  const owner = await one<{ display_name: string }>(db, 'SELECT display_name FROM users WHERE id = ?', [
    input.userId,
  ])
  const personaName = persona.name
  const turns = await loadTurns(db, input.conversationId)

  const request = async (count: number, exclude: string[]): Promise<string[]> => {
    const result = await withProviderKey(db, provider, model, (apiKey) =>
      callUpstream({
        baseUrl: provider.base_url,
        apiKey,
        model,
        // 候选要有多样性，温度比正常聊天更高
        temperature: Math.min(1, (persona.temperature ?? provider.temperature ?? 0.8) + 0.15),
        maxTokens: 400,
        messages: buildReplySuggestionsPrompt({
          personaName,
          userName: owner?.display_name ?? undefined,
          history: turns,
          count,
          exclude,
        }),
        record: {
          db,
          ownerId: persona.owner_id,
          personaId: persona.id,
          conversationId: input.conversationId,
          providerId: provider.id,
          kind: 'suggestion',
        },
      }),
    )
    return parseReplySuggestions(result.content)
  }

  const exclude = (input.exclude ?? []).slice(0, 20)
  const first = pickDistinctSuggestions(await request(ASK_COUNT, exclude), {
    limit: REPLY_SUGGESTION_DEFAULTS.max,
    exclude,
  })
  if (first.length >= REPLY_SUGGESTION_DEFAULTS.min) return first

  // 候选不够：把已经拿到的那几条当成避重清单，再要一批补足
  const topUp = await request(TOPUP_COUNT, [...exclude, ...first]).catch(() => [])
  return pickDistinctSuggestions([...first, ...topUp], {
    limit: REPLY_SUGGESTION_DEFAULTS.max,
    exclude,
  })
}
