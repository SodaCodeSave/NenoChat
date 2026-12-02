import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { getDb } from '../../db'
import { parse } from '../plugins/validate'
import { requireUserId } from '../plugins/auth'
import * as agentService from '../../services/agent-service'
import * as conversationsRepo from '../../db/repo/conversations'
import { emitConversationUpdated } from '../../ws/emitter'

const CompleteSchema = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1).max(120),
})

export async function agentRoutes(app: FastifyInstance): Promise<void> {
  const db = getDb()

  /**
   * 登录后调用：保证助手会话存在并返回当前配置状态。
   * 幂等，多端并发也只会建出一条会话。
   */
  app.post('/agent/ensure', async (request) => {
    const userId = await requireUserId(request)
    const state = await agentService.ensureAgent(db, userId)
    if (state.conversationId) {
      const conversation = await conversationsRepo.findById(db, state.conversationId)
      if (conversation) await emitConversationUpdated(db, conversationsRepo.mapConversation(conversation))
    }
    return { state }
  })

  app.get('/agent/state', async (request) => {
    const userId = await requireUserId(request)
    return { state: await agentService.getAgentState(db, userId) }
  })

  /** 引导收尾：写入默认模型并回一条打码回执 */
  app.post('/agent/complete', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(CompleteSchema, request.body)
    const state = await agentService.completeAgentSetup(db, userId, input)
    return { state }
  })
}
