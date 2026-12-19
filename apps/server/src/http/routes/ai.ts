import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  AiGlobalSettingsPatchSchema,
  AppendAiSegmentSchema,
  AiScheduleQuerySchema,
  AiScheduleSaveSchema,
  normalizeScheduleItems,



  ConversationChatModeSchema,
  GenerationLookupSchema,
  MemoryItemPatchSchema,
  MemoryWriteSchema,
  OpenAiConversationSchema,
  PersonaPatchSchema,
  PersonaPromptUpgradeSchema,
  PersonaSchema,
  PromptPreviewSchema,
  ProviderFaviconSchema,
  ProviderModelsSchema,
  ProviderPatchSchema,
  ProviderSchema,
  ProviderStoredTestSchema,
  ReplySuggestionsSchema,
  StartGenerationSchema,
  TestProviderSchema,

} from '@nenochat/shared'
import { getDb } from '../../db'
import { parse } from '../plugins/validate'
import { requireUserId } from '../plugins/auth'
import { rateLimit } from '../plugins/rate-limit'
import * as aiRepo from '../../db/repo/ai'
import * as conversationsRepo from '../../db/repo/conversations'
import * as aiService from '../../services/ai-service'
import * as dataCleanupService from '../../services/data-cleanup-service'
import * as providerIconService from '../../services/provider-icon-service'
import * as billing from '../../services/ai-billing-service'
import { getAiRechargeUrl, getProviderAd, getSharedAiMode } from '../../services/server-settings-service'
import * as groupAiService from '../../services/group-ai-service'
import * as scheduleService from '../../services/schedule-service'
import { previewProactive } from '../../services/proactive-service'
import * as replySuggestionService from '../../services/reply-suggestion-service'
import { emitConversationUpdated } from '../../ws/emitter'
import { err } from '../../util/errors'

export async function aiRoutes(app: FastifyInstance): Promise<void> {
  const db = getDb()

  /* ----------------------------- 服务商 ----------------------------- */

  app.get('/ai/providers', async (request) => {
    const userId = await requireUserId(request)
    return { providers: await aiService.listProviders(db, userId) }
  })

  /** 服务器统一供 AI 的个人视图：余额、可用模型与单价、充值链接、设置页推广横幅 */
  app.get<{ Querystring: { modelOnly?: string } }>('/ai/balance', async (request) => {
    const userId = await requireUserId(request)
    const enabled = await getSharedAiMode(db)
    // 会话设置只要模型名，不读余额、不扫描模型报价，也不读取推广配置。
    if (request.query.modelOnly === '1') {
      const provider = enabled ? await aiRepo.defaultProvider(db, aiRepo.SYSTEM_AI_OWNER_ID) : null
      return { enabled, defaultProviderModel: provider?.model ?? null }
    }
    // 推广横幅两种模式下都随本接口下发；未开启时为 null，客户端不渲染
    const storedAd = await getProviderAd(db)
    const ad =
      storedAd.enabled && storedAd.text.trim()
        ? { title: storedAd.title, text: storedAd.text, link: storedAd.link, iconUrl: storedAd.iconUrl }
        : null
    if (!enabled) {
      return { enabled: false, balance: await billing.getBalance(db, userId), rechargeUrl: null, models: [], ad }
    }
    // 汇总所有服务器供应商的启用模型（同名取先配置的），供客户端展示可用 AI 与单价
    const seen = new Set<string>()
    const models = (await aiRepo.listProviders(db, aiRepo.SYSTEM_AI_OWNER_ID)).flatMap((provider) =>
      aiRepo.parseProviderModels(provider.models_json).filter((m) => {
        if (!m.enabled || seen.has(m.model)) return false
        seen.add(m.model)
        return true
      }),
    )
    const rechargeUrl = await getAiRechargeUrl(db)
    return {
      enabled: true,
      balance: await billing.getBalance(db, userId),
      rechargeUrl: rechargeUrl || null,
      models,
      ad,
    }
  })

  app.post('/ai/providers', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(ProviderSchema, request.body)
    return { provider: await aiService.createProvider(db, userId, input) }
  })

  app.patch<{ Params: { id: string } }>('/ai/providers/:id', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(ProviderPatchSchema, request.body)
    return { provider: await aiService.updateProvider(db, userId, request.params.id, input) }
  })

  app.delete<{ Params: { id: string } }>('/ai/providers/:id', async (request) => {
    const userId = await requireUserId(request)
    await aiService.deleteProvider(db, userId, request.params.id)
    return { ok: true }
  })

  /** 预览模型列表：保存前用表单里的地址和密钥试拉一次 */
  app.post(
    '/ai/providers/models',
    { preHandler: rateLimit({ max: 20, windowMs: 60_000 }) },
    async (request) => {
      await requireUserId(request)
      const input = parse(ProviderModelsSchema, request.body)
      return { models: await aiService.listProviderModels(input) }
    },
  )

  /** 已保存服务商的模型列表：密钥从服务端托管读出 */
  app.get<{ Params: { id: string } }>(
    '/ai/providers/:id/models',
    { preHandler: rateLimit({ max: 20, windowMs: 60_000 }) },
    async (request) => {
      const userId = await requireUserId(request)
      const provider = await aiRepo.findProvider(db, request.params.id)
      if (!provider || provider.owner_id !== userId) throw err.notFound('服务商不存在')
      const models = await aiService.listProviderModels({
        baseUrl: provider.base_url,
        apiKey: await aiService.resolveServerApiKey(db, provider, provider.model),
      })
      return { models }
    },
  )

  /** 用某一把 Key 拉模型列表，并把拉到的模型记成这把 Key 的绑定 */
  app.post<{ Params: { id: string; keyId: string } }>(
    '/ai/providers/:id/keys/:keyId/models',
    { preHandler: rateLimit({ max: 20, windowMs: 60_000 }) },
    async (request) => {
      const userId = await requireUserId(request)
      return await aiService.syncProviderKeyModels(db, userId, request.params.id, request.params.keyId)
    },
  )

  /** 按端点抓取站点图标：服务端下载后落附件，返回相对地址供表单保存 */
  app.post(
    '/ai/providers/favicon',
    { preHandler: rateLimit({ max: 20, windowMs: 60_000 }) },
    async (request) => {
      const userId = await requireUserId(request)
      const input = parse(ProviderFaviconSchema, request.body)
      return await providerIconService.fetchProviderFavicon(db, userId, input.baseUrl)
    },
  )

  /** 测试连接：由服务端代发一次最小请求，避免浏览器跨域 */
  app.post(
    '/ai/providers/test',
    { preHandler: rateLimit({ max: 20, windowMs: 60_000 }) },
    async (request) => {
      await requireUserId(request)
      const input = parse(TestProviderSchema, request.body)
      return await aiService.testProvider(input)
    },
  )

  /** 测试已保存服务商：密钥用服务端托管的那份，表单密钥不回显时也能验证真实配置 */
  app.post<{ Params: { id: string } }>(
    '/ai/providers/:id/test',
    { preHandler: rateLimit({ max: 20, windowMs: 60_000 }) },
    async (request) => {
      const userId = await requireUserId(request)
      const override = parse(ProviderStoredTestSchema, request.body ?? {})
      return await aiService.testStoredProvider(db, userId, request.params.id, override)
    },
  )

  /** 余额探测：由服务端代查各家余额接口并缓存结果 */
  app.post<{ Params: { id: string } }>('/ai/providers/:id/balance', async (request) => {
    const userId = await requireUserId(request)
    return { provider: await aiService.refreshProviderBalance(db, userId, request.params.id) }
  })

  /* ------------------------------ 角色 ------------------------------ */

  app.get('/ai/personas', async (request) => {
    const userId = await requireUserId(request)
    return { personas: await aiService.listPersonas(db, userId) }
  })

  app.post<{ Params: { id: string } }>('/ai/personas/:id/proactive-preview',
    { preHandler: rateLimit({ max: 20, windowMs: 60_000 }) }, async (request) => {
      const userId = await requireUserId(request)
      return previewProactive(db, userId, request.params.id, request.log)
    })

  app.post('/ai/personas', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(PersonaSchema, request.body)
    return { persona: await aiService.createPersona(db, userId, input) }
  })

  app.patch<{ Params: { id: string } }>('/ai/personas/:id', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(PersonaPatchSchema, request.body)
    return { persona: await aiService.updatePersona(db, userId, request.params.id, input) }
  })

  app.delete<{ Params: { id: string } }>('/ai/personas/:id', async (request) => {
    const userId = await requireUserId(request)
    await aiService.deletePersona(db, userId, request.params.id)
    return { ok: true }
  })

  /**
   * 提示词预览：用与真实回复同一套组装逻辑，把最终上下文摊给用户看。
   * 支持只传草稿（还没保存的编辑器内容），草稿字段优先于已保存的值。
   */
  app.post(
    '/ai/prompt/preview',
    { preHandler: rateLimit({ max: 60, windowMs: 60_000 }) },
    async (request) => {
      const userId = await requireUserId(request)
      const input = parse(PromptPreviewSchema, request.body ?? {})
      return await aiService.previewPersonaPrompt(db, userId, input)
    },
  )

  /**
   * 用 AI 把旧版角色内容拆成结构化字段。
   * 只返回草稿，不落库：用户在编辑器里核对后自己保存，原文在此之前一直保留。
   */
  app.post(
    '/ai/prompt/upgrade',
    { preHandler: rateLimit({ max: 10, windowMs: 60_000 }) },
    async (request) => {
      const userId = await requireUserId(request)
      const input = parse(PersonaPromptUpgradeSchema, request.body ?? {})
      return await aiService.upgradePersonaPrompt(db, userId, input)
    },
  )

  /* ------------------------------ 日程 ------------------------------ */

  const ownedPersona = async (userId: string, personaId: string): Promise<aiRepo.PersonaRow> => {
    const persona = await aiRepo.findPersona(db, personaId)
    if (!persona || persona.owner_id !== userId) throw err.notFound('角色不存在')
    return persona
  }

  /** 读取某天的日程；date 缺省为今天，只读不触发生成 */
  app.get<{ Params: { id: string } }>('/ai/personas/:id/schedule', async (request) => {
    const userId = await requireUserId(request)
    const persona = await ownedPersona(userId, request.params.id)
    const query = parse(AiScheduleQuerySchema, request.query)
    return {
      schedule: await scheduleService.getSchedule(
        db,
        persona.id,
        query.date ?? scheduleService.todayKey(),
      ),
    }
  })

  /** 确保当天有日程：服务端密钥直接生成，本机密钥让客户端生成后回传 */
  app.post<{ Params: { id: string } }>('/ai/personas/:id/schedule/ensure', async (request) => {
    const userId = await requireUserId(request)
    const persona = await ownedPersona(userId, request.params.id)
    const query = parse(AiScheduleQuerySchema, request.body ?? {})
    return {
      schedule: await scheduleService.ensureSchedule(
        db,
        persona,
        query.date ?? scheduleService.todayKey(),
      ),
    }
  })

  /** 强制重新生成当天的日程 */
  app.post<{ Params: { id: string } }>(
    '/ai/personas/:id/schedule/generate',
    { preHandler: rateLimit({ max: 20, windowMs: 60_000 }) },
    async (request) => {
      const userId = await requireUserId(request)
      const persona = await ownedPersona(userId, request.params.id)
      const query = parse(AiScheduleQuerySchema, request.body ?? {})
      return {
        schedule: await scheduleService.regenerateSchedule(
          db,
          persona,
          query.date ?? scheduleService.todayKey(),
        ),
      }
    },
  )

  /** 保存日程：手动编辑与客户端本地生成的结果都走这里 */
  app.post<{ Params: { id: string } }>('/ai/personas/:id/schedule', async (request) => {
    const userId = await requireUserId(request)
    const persona = await ownedPersona(userId, request.params.id)
    const input = parse(AiScheduleSaveSchema, request.body)
    const items = normalizeScheduleItems(input.items)
    if (items.length === 0) throw err.validation('日程内容不合法')

    return {
      schedule: await scheduleService.saveSchedule(db, {
        ownerId: userId,
        personaId: persona.id,
        dayKey: input.dayKey,
        items,
        source: input.source ?? 'manual',
      }),
    }
  })

  /* --------------------------- 全局自动互动 --------------------------- */

  app.get('/ai/settings', async (request) => {
    const userId = await requireUserId(request)
    return { settings: await aiRepo.readGlobalSettings(db, userId) }
  })

  app.patch('/ai/settings', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(AiGlobalSettingsPatchSchema, request.body)
    return { settings: await aiRepo.writeGlobalSettings(db, userId, input) }
  })

  /* --------------------------- 快捷回复候选 --------------------------- */

  /** GalGame 模式：按当前对话生成用户下一句可选的回复，服务端负责去重与补足 */
  app.post(
    '/ai/reply-suggestions',
    { preHandler: rateLimit({ max: 30, windowMs: 60_000 }) },
    async (request) => {
      const userId = await requireUserId(request)
      const input = parse(ReplySuggestionsSchema, request.body)
      const suggestions = await replySuggestionService.generateReplySuggestions(db, {
        userId,
        conversationId: input.conversationId,
        exclude: input.exclude,
      })
      return { suggestions }
    },
  )

  /* ------------------------------ 会话 ------------------------------ */

  /** 批量读对话模式：客户端启动时一次拿全，之后切换只在本地更新 */
  app.get('/ai/sessions', async (request) => {
    const userId = await requireUserId(request)
    return { sessions: await aiService.listChatModes(db, userId) }
  })

  /** 切换会话的对话模式：只改这个会话，角色的默认值不动 */
  app.patch<{ Params: { id: string } }>('/ai/conversations/:id/mode', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(ConversationChatModeSchema, request.body)
    const chatMode = await aiService.setConversationChatMode(
      db,
      userId,
      request.params.id,
      input.chatMode,
    )
    return { conversationId: request.params.id, chatMode, sessions: await aiService.listChatModes(db, userId) }
  })

  app.get<{ Params: { id: string } }>('/ai/conversations/:id/current-scene', async (request) => {
    const userId = await requireUserId(request)
    return aiService.getConversationScene(db, userId, request.params.id)
  })

  app.patch<{ Params: { id: string } }>('/ai/conversations/:id/current-scene', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(z.object({ currentScene: z.string().trim().max(500).nullable() }), request.body)
    return aiService.setConversationScene(db, userId, request.params.id, input.currentScene)
  })

  app.post('/ai/conversations', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(OpenAiConversationSchema, request.body)
    const conversation = await aiService.openConversation(db, userId, input)
    await emitConversationUpdated(db, conversation)
    return { conversation }
  })

  /** 追加一条 AI 分段消息（AI 会话内部使用） */
  app.post<{ Params: { id: string } }>('/ai/conversations/:id/messages', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(AppendAiSegmentSchema, request.body)
    // 归属校验：服务层只校验会话类型，这里必须确认会话属于当前用户，防止拿他人会话 ULID 注入消息
    const conv = await conversationsRepo.findById(db, request.params.id)
    if (!conv || conv.type !== 'ai') throw err.notFound('AI 会话不存在')
    if (conv.ai_owner_user_id !== userId) throw err.forbidden('无权访问该 AI 会话')
    const message = await aiService.appendAiSegment(db, request.params.id, {
      generationId: input.generationId,
      index: input.index,
      content: input.content,
      clientNonce: input.clientNonce,
      model: input.model,
      totalSegments: input.totalSegments,
      proactive: input.proactive,
      connector: input.connector,
    })
    return { message }
  })

  /* ------------------------------ 生成 ------------------------------ */

  /**
   * 按幂等键回查这一轮生成是否已经在跑或已经跑完。
   * 客户端的生成请求可能在退到后台时被系统掐断，收不到回执不代表服务端没开工；
   * 有这个查询就能区分「只是回执丢了」和「请求压根没到」。
   */
  app.get('/ai/generations/lookup', async (request) => {
    const userId = await requireUserId(request)
    const query = parse(GenerationLookupSchema, request.query)
    const conv = await conversationsRepo.findById(db, query.conversationId)
    if (!conv || conv.type !== 'ai') return { generation: null }
    if (conv.ai_owner_user_id !== userId) throw err.forbidden('无权访问该 AI 会话')
    const generation = await aiRepo.findGenerationByNonce(db, query.conversationId, query.clientNonce)
    return { generation: generation ?? null }
  })

  /** 服务端托管密钥时由此触发生成，分条结果通过普通消息事件下发 */
  app.post(
    '/ai/generations',
    { preHandler: rateLimit({ max: 20, windowMs: 60_000 }) },
    async (request) => {
      const userId = await requireUserId(request)
      const input = parse(StartGenerationSchema, request.body)
      const result = await aiService.generateOnServer(db, {
        conversationId: input.conversationId,
        userId,
        content: input.content,
        clientNonce: input.clientNonce,
        providerId: input.providerId,
        tzOffset: input.tzOffset,
        mode: input.mode,
        regenerateMessageId: input.regenerateMessageId,
      })
      return { generation: result }
    },
  )

  // 使用独立入口：新版客户端连旧服务端时返回 404，不会把重试当作发送新消息。
  app.post(
    '/ai/generations/retry',
    { preHandler: rateLimit({ max: 20, windowMs: 60_000 }) },
    async (request) => {
      const userId = await requireUserId(request)
      const input = parse(StartGenerationSchema, request.body)
      if (!input.retryUserMessageId) throw err.validation('缺少要重试的用户消息')
      const generation = await aiService.generateOnServer(db, {
        conversationId: input.conversationId,
        userId,
        content: '',
        clientNonce: input.clientNonce,
        providerId: input.providerId,
        tzOffset: input.tzOffset,
        retryUserMessageId: input.retryUserMessageId,
      })
      return { generation }
    },
  )

  // 独立入口便于新版客户端在旧服务端发送正文前安全降级。
  app.get('/ai/generations/scene-note', async (request) => {
    const userId = await requireUserId(request)
    const { conversationId } = parse(z.object({ conversationId: z.string().min(1) }), request.query)
    await aiService.assertSceneNoteScope(db, userId, conversationId)
    return { supported: true }
  })
  app.post(
    '/ai/generations/scene-note',
    { preHandler: rateLimit({ max: 20, windowMs: 60_000 }) },
    async (request) => {
      const userId = await requireUserId(request)
      const input = parse(StartGenerationSchema.extend({
        sceneNote: z.string().trim().min(1).max(1000),
        retryUserMessageId: z.string().min(1),
      }), request.body)
      const generation = await aiService.generateOnServer(db, {
        conversationId: input.conversationId,
        userId,
        content: input.content,
        clientNonce: input.clientNonce,
        providerId: input.providerId,
        tzOffset: input.tzOffset,
        retryUserMessageId: input.retryUserMessageId,
        sceneNote: input.sceneNote,
      })
      return { generation }
    },
  )

  /** 按会话和客户端请求标识停止生成，不能停止他人的会话。 */
  app.post('/ai/generations/cancel', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(GenerationLookupSchema, request.body)
    const conv = await conversationsRepo.findById(db, input.conversationId)
    if (!conv || conv.type !== 'ai') throw err.notFound('AI 会话不存在')
    if (conv.ai_owner_user_id !== userId) throw err.forbidden('无权访问该 AI 会话')
    return { ok: aiService.cancelServerGeneration(userId, input.conversationId, input.clientNonce) }
  })

  /** 服务端识图分析一张表情包的情绪标签 */
  app.post(
    '/ai/stickers/analyze',
    { preHandler: rateLimit({ max: 20, windowMs: 60_000 }) },
    async (request) => {
      const userId = await requireUserId(request)
      const input = parse(z.object({ stickerId: z.string().min(1) }), request.body)
      const tags = await aiService.analyzeStickerOnServer(db, userId, input.stickerId)
      return { tags }
    },
  )

  /* ------------------------------ 调试模式 ------------------------------ */

  /** 会话用量汇总：缓存命中率、token 消耗、上下文水位 */
  app.get('/ai/debug/summary', async (request) => {
    const userId = await requireUserId(request)
    const query = parse(z.object({ conversationId: z.string().min(1) }), request.query)
    return { summary: await aiService.debugSummary(db, userId, query.conversationId) }
  })

  /** 会话最近的群聊决策记录（含规则层未放行与 SKIP） */
  app.get('/ai/debug/decisions', async (request) => {
    const userId = await requireUserId(request)
    const query = parse(
      z.object({
        conversationId: z.string().min(1),
        limit: z.coerce.number().int().min(1).max(500).optional(),
      }),
      request.query,
    )
    return {
      decisions: await aiService.listGroupDecisions(db, userId, query.conversationId, query.limit ?? 200),
    }
  })

  /** 按 refId 批量查最近一次 usage（消息内联调试条） */
  app.post('/ai/debug/usage-batch', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(z.object({ refIds: z.array(z.string().min(1)).max(200) }), request.body)
    return { usage: await aiService.usageByRefs(db, userId, input.refIds) }
  })

  /** 单轮 AI 回复的完整调试信息：耗时/首字延迟/模型/服务商/工具调用/生图提示词 */
  app.get('/ai/debug/generation', async (request) => {
    const userId = await requireUserId(request)
    const query = parse(z.object({ generationId: z.string().min(1) }), request.query)
    return { debug: await aiService.generationDebug(db, userId, query.generationId) }
  })

  /** 主人的 token 用量统计：总览、24h/7d/30d 时间序列与按模型/功能/角色聚合 */
  app.get('/ai/usage/stats', async (request) => {
    const userId = await requireUserId(request)
    const query = parse(
      z.object({
        window: z.enum(['24h', '7d', '30d']),
        tzOffset: z.coerce.number().int().min(-840).max(840).optional(),
      }),
      request.query,
    )
    return { stats: await aiService.usageStats(db, userId, query.window, query.tzOffset) }
  })

  /* ------------------------------ 记忆 ------------------------------ */
  /** 清空当前账号的全部 AI 记忆，聊天记录保留 */
  app.delete('/ai/memory', async (request) => {
    const userId = await requireUserId(request)
    await dataCleanupService.deleteAllMemories(db, userId)
    return { ok: true }
  })

  /** 只清空这一个 AI 会话的聊天记录，会话保留 */
  app.delete<{ Params: { id: string } }>('/ai/conversations/:id/messages', async (request) => {
    const userId = await requireUserId(request)
    await dataCleanupService.deleteConversationChatHistory(db, userId, request.params.id)
    return { ok: true }
  })

  /** 只清空这一个 AI 会话作用域的记忆 */
  app.delete<{ Params: { id: string } }>('/ai/conversations/:id/memory', async (request) => {
    const userId = await requireUserId(request)
    await dataCleanupService.deleteConversationMemories(db, userId, request.params.id)
    return { ok: true }
  })

  app.get<{ Params: { id: string } }>('/ai/conversations/:id/memory', async (request) => {
    const userId = await requireUserId(request)
    return await aiService.listMemory(db, userId, request.params.id)
  })

  app.get<{ Params: { id: string; messageId: string } }>(
    '/ai/conversations/:id/messages/:messageId/memory',
    async (request) => {
      const userId = await requireUserId(request)
      return await aiService.listTurnMemory(db, userId, request.params.id, request.params.messageId)
    },
  )

  app.post<{ Params: { id: string } }>('/ai/conversations/:id/memory', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(MemoryWriteSchema, request.body)
    await aiService.writeMemory(db, userId, request.params.id, input)
    return { ok: true }
  })

  app.delete<{ Params: { id: string; factId: string } }>(
    '/ai/conversations/:id/memory/facts/:factId',
    async (request) => {
      const userId = await requireUserId(request)
      await aiService.deleteFact(db, userId, request.params.id, request.params.factId)
      return { ok: true }
    },
  )

  // 记忆条目治理：改内容 / 改类型 / pin（importance=1）/ 让某条失效
  app.patch<{ Params: { id: string; itemId: string } }>(
    '/ai/conversations/:id/memory/items/:itemId',
    async (request) => {
      const userId = await requireUserId(request)
      const patch = parse(MemoryItemPatchSchema, request.body)
      await aiService.updateMemoryItem(db, userId, request.params.id, request.params.itemId, patch)
      return { ok: true }
    },
  )

  app.delete<{ Params: { id: string; itemId: string } }>(
    '/ai/conversations/:id/memory/items/:itemId',
    async (request) => {
      const userId = await requireUserId(request)
      await aiService.deleteFact(db, userId, request.params.id, request.params.itemId)
      return { ok: true }
    },
  )
}
