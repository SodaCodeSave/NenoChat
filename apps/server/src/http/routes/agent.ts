import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { NENO_ACTION_LIMIT, ulid } from '@nenochat/shared'
import { getDb } from '../../db'
import { parse } from '../plugins/validate'
import { requireUserId } from '../plugins/auth'
import * as agentService from '../../services/agent-service'
import * as aiService from '../../services/ai-service'
import * as conversationsRepo from '../../db/repo/conversations'
import { emitConversationUpdated } from '../../ws/emitter'
import { err } from '../../util/errors'

const CompleteSchema = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1).max(120),
})

const ActionResultSchema = z.object({
  conversationId: z.string().min(1),
  results: z
    .array(
      z.object({
        type: z.string().min(1).max(40),
        ok: z.boolean(),
        message: z.string().max(300).optional(),
      }),
    )
    .min(1)
    .max(NENO_ACTION_LIMIT),
})

/** 把客户端执行结果整理成一段模型能读懂的输入 */
function renderResults(results: Array<{ type: string; ok: boolean; message?: string }>): string {
  const lines = results.map(
    (item) => `- ${item.type}：${item.ok ? '成功' : '失败'}${item.message ? `（${item.message}）` : ''}`,
  )
  return [
    '[系统] 用户刚点了「应用」，以下动作已在他的客户端上执行完毕：',
    ...lines,
    '用一两句话回应：成功的简单确认，失败的说明原因并给出替代做法。不要重复解释改了哪些设置，也不要再输出指令。',
  ].join('\n')
}

export async function agentRoutes(app: FastifyInstance): Promise<void> {
  const db = getDb()

  /**
   * 登录后调用：保证助手会话存在并返回当前配置状态。
   * 幂等，多端并发也只会建出一条会话。
   */
  app.post('/agent/ensure', async (request) => {
    const userId = await requireUserId(request)
    await agentService.assertAgentEnabled(db)
    const state = await agentService.ensureAgent(db, userId)
    if (state.conversationId) {
      const conversation = await conversationsRepo.findById(db, state.conversationId)
      if (conversation) await emitConversationUpdated(db, conversationsRepo.mapConversation(conversation))
    }
    return { state }
  })

  app.get('/agent/state', async (request) => {
    const userId = await requireUserId(request)
    await agentService.assertAgentEnabled(db)
    return { state: await agentService.getAgentState(db, userId) }
  })

  /** 引导收尾：写入默认模型并回一条打码回执 */
  app.post('/agent/complete', async (request) => {
    const userId = await requireUserId(request)
    await agentService.assertAgentEnabled(db)
    const input = parse(CompleteSchema, request.body)
    const state = await agentService.completeAgentSetup(db, userId, input)
    return { state }
  })

  /**
   * 客户端把「应用」的结果回传回来。
   * 不落用户消息，直接把结果作为本轮输入喂给模型，让它接着往下说。
   */
  app.post('/agent/actions/result', async (request) => {
    const userId = await requireUserId(request)
    await agentService.assertAgentEnabled(db)
    const input = parse(ActionResultSchema, request.body)

    const conversation = await conversationsRepo.findById(db, input.conversationId)
    if (!conversation || conversation.type !== 'ai') throw err.notFound('会话不存在')
    if (conversation.ai_owner_user_id !== userId) throw err.forbidden('无权访问该会话')
    if (!(await agentService.isAgentConversationId(db, input.conversationId))) {
      throw err.forbidden('这个会话不是内置助手')
    }

    const note = renderResults(input.results)
    // 生成要几秒，先回执让客户端收起等待态；回复通过普通消息事件下发
    void aiService
      .generateOnServer(db, {
        conversationId: input.conversationId,
        userId,
        content: note,
        systemNote: note,
        clientNonce: ulid(),
      })
      .catch((e) => {
        console.warn('[agent] 结果回传后生成失败', e)
      })

    return { ok: true }
  })
}
