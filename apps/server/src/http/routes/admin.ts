import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  MAX_UPLOAD_IMAGE_BYTES,
  PASSWORD_MIN_LENGTH,
  ProviderModelsSchema,
  ProviderPatchSchema,
  ProviderSchema,
  ProviderStoredTestSchema,
  TestProviderSchema,
} from '@nenochat/shared'
import { getDb } from '../../db'
import { parse } from '../plugins/validate'
import { requireAdmin, type AdminIdentity } from '../plugins/auth'
import { rateLimit } from '../plugins/rate-limit'
import { env } from '../../env'
import { APP_VERSION, BUILD_STAMP, MIN_CLIENT_VERSION } from '../../version'
import * as adminService from '../../services/admin-service'
import * as aiService from '../../services/ai-service'
import * as billing from '../../services/ai-billing-service'
import * as usersRepo from '../../db/repo/users'
import {
  REGISTRATION_MODES,
  getAgentEnabled,
  getAiRechargeUrl,
  getExternalConnectorsEnabled,
  getProviderAd,
  getRegistrationMode,
  getServerName,
  getSharedAiMode,
  setAgentEnabled,
  setAiRechargeUrl,
  setExternalConnectorsEnabled,
  setProviderAd,
  setRegistrationMode,
  setServerName,
  setSharedAiMode,
} from '../../services/server-settings-service'
import { reloadExternalConnectors } from '../../connectors/bootstrap'
import * as adminAuditRepo from '../../db/repo/admin-audit'
import * as aiRepo from '../../db/repo/ai'
import { imGate, setImEnabled } from '../../im/gate'
import { err } from '../../util/errors'

/**
 * 管理面板 API。全部挂 /api/v1/admin/*，每个入口先过 requireAdmin
 * （JWT + 回库核对 is_admin），所有写操作写审计日志。
 */

const PageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
})

const ListUsersQuery = PageQuery.extend({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['active', 'disabled']).optional(),
})

const SetAdminBody = z.object({ isAdmin: z.boolean() })
const ResetPasswordBody = z.object({
  password: z.string().min(PASSWORD_MIN_LENGTH, `密码至少 ${PASSWORD_MIN_LENGTH} 位`).max(128, '密码过长'),
})
const CreateInviteBody = z.object({
  maxUses: z.number().int().min(1).max(1000),
  expiresInDays: z.number().int().min(1).max(3650).optional().nullable(),
})
const ListConversationsQuery = PageQuery.extend({
  type: z.enum(['direct', 'group', 'ai']).optional(),
  q: z.string().trim().max(100).optional(),
})
const ListMessagesQuery = z.object({
  beforeSeq: z.coerce.number().int().positive().optional(),
})
const ListPostsQuery = PageQuery.extend({ q: z.string().trim().max(100).optional() })
const ListFilesQuery = PageQuery.extend({
  kind: z.string().trim().max(32).optional(),
  q: z.string().trim().max(100).optional(),
  includeDeleted: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
})
const AiUsageQuery = z.object({ window: z.enum(['24h', '7d', '30d']).default('7d') })
const UpdateSettingsBody = z.object({
  serverName: z.string().trim().min(1, '服务器名不能为空').max(50, '服务器名过长').optional(),
  registrationMode: z.enum(['open', 'invite', 'closed']).optional(),
})
const SharedModeBody = z.object({ enabled: z.boolean() })
const AgentEnabledBody = z.object({ enabled: z.boolean() })
const ExternalConnectorsBody = z.object({ enabled: z.boolean() })
const RechargeUrlBody = z.object({
  url: z
    .string()
    .trim()
    .max(512)
    .refine((v) => v === '' || /^https?:\/\//i.test(v), '充值链接必须是 http(s) 地址'),
})
/** 模型设置页推广横幅：文案里的 {甲|乙|丙} 段由客户端滚动轮换 */
const ProviderAdBody = z.object({
  enabled: z.boolean(),
  title: z.string().trim().max(60, '标题过长'),
  text: z.string().trim().max(200, '文案过长'),
  link: z
    .string()
    .trim()
    .max(512)
    .refine((v) => v === '' || /^https?:\/\//i.test(v), '跳转链接必须是 http(s) 地址'),
  iconUrl: z
    .string()
    .trim()
    .max(512)
    .refine((v) => v === '' || /^https?:\/\//i.test(v), '图标地址必须是 http(s) URL'),
})
const BalanceAdjustBody = z.object({
  delta: z.number().refine((v) => v !== 0, '调整金额不能为 0').refine(
    (v) => Math.abs(v) <= 1_000_000,
    '单次调整上限 100 万',
  ),
})

async function recordAudit(
  db: ReturnType<typeof getDb>,
  admin: AdminIdentity,
  action: string,
  targetType: string,
  targetId?: string | null,
  detail?: unknown,
): Promise<void> {
  await adminAuditRepo.insert(db, {
    actorId: admin.userId,
    action,
    targetType,
    targetId: targetId ?? null,
    detail,
  })
}

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  const db = getDb()

  /* ------------------------------ 概览 ------------------------------ */

  app.get('/admin/stats', async (request) => {
    await requireAdmin(request)
    return await adminService.getStats(db)
  })

  /* ------------------------------ 用户 ------------------------------ */

  app.get('/admin/users', async (request) => {
    await requireAdmin(request)
    const query = parse(ListUsersQuery, request.query)
    return await adminService.listUsers(db, query)
  })

  app.get<{ Params: { id: string } }>('/admin/users/:id', async (request) => {
    await requireAdmin(request)
    return await adminService.getUserDetail(db, request.params.id)
  })

  app.get<{ Params: { id: string } }>('/admin/users/:id/devices', async (request) => {
    await requireAdmin(request)
    return await adminService.listUserDevices(db, request.params.id)
  })

  app.delete<{ Params: { id: string; deviceId: string } }>('/admin/users/:id/devices/:deviceId', async (request) => {
    const admin = await requireAdmin(request)
    await adminService.removeUserDevice(db, request.params.id, request.params.deviceId)
    await recordAudit(db, admin, 'device.remove', 'device', request.params.deviceId, {
      userId: request.params.id,
    })
    return { ok: true }
  })

  app.post<{ Params: { id: string } }>('/admin/users/:id/disable', async (request) => {
    const admin = await requireAdmin(request)
    const user = await adminService.setUserStatus(db, request.params.id, 'disabled')
    await recordAudit(db, admin, 'user.disable', 'user', request.params.id)
    return { user }
  })

  app.post<{ Params: { id: string } }>('/admin/users/:id/enable', async (request) => {
    const admin = await requireAdmin(request)
    const user = await adminService.setUserStatus(db, request.params.id, 'active')
    await recordAudit(db, admin, 'user.enable', 'user', request.params.id)
    return { user }
  })

  app.post<{ Params: { id: string } }>('/admin/users/:id/reset-password', async (request) => {
    const admin = await requireAdmin(request)
    const input = parse(ResetPasswordBody, request.body)
    await adminService.resetPassword(db, request.params.id, input.password)
    // 审计里绝不落密码内容
    await recordAudit(db, admin, 'user.reset_password', 'user', request.params.id)
    return { ok: true }
  })

  app.post<{ Params: { id: string } }>('/admin/users/:id/set-admin', async (request) => {
    const admin = await requireAdmin(request)
    const input = parse(SetAdminBody, request.body)
    if (request.params.id === admin.userId && !input.isAdmin) {
      throw err.forbidden('不能撤销自己的管理员权限')
    }
    const user = await adminService.setIsAdmin(db, request.params.id, input.isAdmin)
    await recordAudit(db, admin, 'user.set_admin', 'user', request.params.id, { isAdmin: input.isAdmin })
    return { user }
  })

  app.delete<{ Params: { id: string } }>('/admin/users/:id', async (request) => {
    const admin = await requireAdmin(request)
    const result = await adminService.deleteUser(db, request.params.id, admin.userId)
    await recordAudit(db, admin, 'user.delete', 'user', request.params.id, {
      removedMessages: result.removedMessages.length,
      removedPosts: result.removedPostIds.length,
      transferredConversations: result.transferredConversations.length,
    })
    return { ok: true }
  })

  /* ------------------------------ 邀请码 ------------------------------ */

  app.get('/admin/invites', async (request) => {
    await requireAdmin(request)
    return await adminService.listInvites(db)
  })

  app.post('/admin/invites', async (request) => {
    const admin = await requireAdmin(request)
    const input = parse(CreateInviteBody, request.body)
    const invite = await adminService.createInvite(db, admin.userId, input)
    await recordAudit(db, admin, 'invite.create', 'invite', invite.code, {
      maxUses: input.maxUses,
      expiresInDays: input.expiresInDays ?? null,
    })
    return { invite }
  })

  app.delete<{ Params: { code: string } }>('/admin/invites/:code', async (request) => {
    const admin = await requireAdmin(request)
    await adminService.deleteInvite(db, request.params.code)
    await recordAudit(db, admin, 'invite.delete', 'invite', request.params.code)
    return { ok: true }
  })

  /* ------------------------------ 会话与消息 ------------------------------ */

  app.get('/admin/conversations', async (request) => {
    await requireAdmin(request)
    const query = parse(ListConversationsQuery, request.query)
    return await adminService.listConversations(db, query)
  })

  app.get<{ Params: { id: string } }>('/admin/conversations/:id/messages', async (request) => {
    await requireAdmin(request)
    const query = parse(ListMessagesQuery, request.query)
    return await adminService.listConversationMessages(db, request.params.id, query)
  })

  app.delete<{ Params: { id: string } }>('/admin/messages/:id', async (request) => {
    const admin = await requireAdmin(request)
    const message = await adminService.recallMessage(db, request.params.id, admin.userId)
    await recordAudit(db, admin, 'message.recall', 'message', request.params.id, {
      conversationId: message.conversationId,
    })
    return { message }
  })

  /* ------------------------------ 动态与评论 ------------------------------ */

  app.get('/admin/posts', async (request) => {
    await requireAdmin(request)
    const query = parse(ListPostsQuery, request.query)
    return await adminService.listPosts(db, query)
  })

  /** 管理员查看任意动态的评论区（含作者信息，正文脱敏），供定位违规评论 */
  app.get<{ Params: { id: string } }>('/admin/posts/:id/comments', async (request) => {
    await requireAdmin(request)
    return { comments: await adminService.listPostComments(db, request.params.id) }
  })

  app.delete<{ Params: { id: string } }>('/admin/posts/:id', async (request) => {
    const admin = await requireAdmin(request)
    await adminService.deletePost(db, request.params.id)
    await recordAudit(db, admin, 'post.delete', 'post', request.params.id)
    return { ok: true }
  })

  app.delete<{ Params: { id: string } }>('/admin/comments/:id', async (request) => {
    const admin = await requireAdmin(request)
    const result = await adminService.deleteComment(db, request.params.id)
    await recordAudit(db, admin, 'comment.delete', 'comment', request.params.id, {
      postId: result.postId,
    })
    return { ok: true }
  })

  /* ------------------------------ 文件与存储 ------------------------------ */

  app.get('/admin/files', async (request) => {
    await requireAdmin(request)
    const query = parse(ListFilesQuery, request.query)
    return await adminService.listFiles(db, query)
  })

  app.delete<{ Params: { id: string } }>('/admin/files/:id', async (request) => {
    const admin = await requireAdmin(request)
    await adminService.deleteFile(db, request.params.id)
    await recordAudit(db, admin, 'file.delete', 'attachment', request.params.id)
    return { ok: true }
  })

  app.post('/admin/files/gc', async (request) => {
    const admin = await requireAdmin(request)
    const result = await adminService.runGc(db)
    await recordAudit(db, admin, 'file.gc', 'storage', null, { ...result })
    return { result }
  })

  /* ------------------------------ 服务器设置 ------------------------------ */

  app.get('/admin/settings', async (request) => {
    await requireAdmin(request)
    const [serverName, registrationMode, agentEnabled, externalConnectorsEnabled] = await Promise.all([
      getServerName(db),
      getRegistrationMode(db),
      getAgentEnabled(db),
      getExternalConnectorsEnabled(db),
    ])
    return {
      serverName,
      registrationMode,
      agentEnabled,
      externalConnectorsEnabled,
      env: { serverName: env.SERVER_NAME, registrationMode: env.REGISTRATION_MODE },
      version: APP_VERSION,
      buildStamp: BUILD_STAMP,
      minClientVersion: MIN_CLIENT_VERSION,
      maxUploadMb: Math.round(MAX_UPLOAD_IMAGE_BYTES / (1024 * 1024)),
    }
  })

  app.patch('/admin/settings', async (request) => {
    const admin = await requireAdmin(request)
    const input = parse(UpdateSettingsBody, request.body)
    const detail: Record<string, unknown> = {}
    if (input.serverName !== undefined) {
      await setServerName(db, input.serverName)
      detail.serverName = input.serverName
    }
    if (input.registrationMode !== undefined) {
      await setRegistrationMode(db, input.registrationMode)
      detail.registrationMode = input.registrationMode
    }
    await recordAudit(db, admin, 'settings.update', 'server_settings', null, detail)
    const [serverName, registrationMode] = await Promise.all([
      getServerName(db),
      getRegistrationMode(db),
    ])
    return { serverName, registrationMode }
  })

  /** 内置助手开关：独立于基础设置，切换后立即对所有客户端生效 */
  app.patch('/admin/settings/agent', async (request) => {
    const admin = await requireAdmin(request)
    const input = parse(AgentEnabledBody, request.body)
    await setAgentEnabled(db, input.enabled)
    await recordAudit(db, admin, 'settings.agent', 'server_settings', null, {
      enabled: input.enabled,
    })
    return { agentEnabled: input.enabled }
  })

  /**
   * 外部连接器总开关：开启后允许导入并加载外部插件，关闭立即卸载已加载的插件。
   * 切换后马上重载，不需要重启服务。
   */
  app.patch('/admin/settings/external-connectors', async (request) => {
    const admin = await requireAdmin(request)
    const input = parse(ExternalConnectorsBody, request.body)
    await setExternalConnectorsEnabled(db, input.enabled)
    const reloaded = await reloadExternalConnectors(db)
    await recordAudit(db, admin, 'settings.external_connectors', 'server_settings', null, {
      enabled: input.enabled,
      loaded: reloaded.loaded,
      failed: reloaded.failed,
    })
    return {
      externalConnectorsEnabled: input.enabled,
      loaded: reloaded.loaded,
      failed: reloaded.failed,
    }
  })

  app.get('/admin/settings/im', async (request) => {
    await requireAdmin(request)
    const { enabled } = await imGate(db)
    return { enabled }
  })

  app.patch('/admin/settings/im', async (request) => {
    const admin = await requireAdmin(request)
    const input = parse(z.strictObject({ enabled: z.boolean() }), request.body)
    await setImEnabled(db, input.enabled)
    await recordAudit(db, admin, 'settings.im', 'server_settings', null, { enabled: input.enabled })
    return { enabled: input.enabled }
  })

  /* ------------------------ AI 配置（全服共享供应商与余额） ------------------------ */

  app.get('/admin/ai/providers', async (request) => {
    await requireAdmin(request)
    return {
      sharedMode: await getSharedAiMode(db),
      rechargeUrl: await getAiRechargeUrl(db),
      providerAd: await getProviderAd(db),
      providers: await aiService.listProviders(db, billing.SYSTEM_AI_OWNER_ID),
    }
  })

  app.patch('/admin/ai/provider-ad', async (request) => {
    const admin = await requireAdmin(request)
    const input = parse(ProviderAdBody, request.body)
    if (input.enabled && !input.text) throw err.validation('开启广告前先填写文案')
    const providerAd = {
      enabled: input.enabled,
      title: input.title,
      text: input.text,
      link: input.link,
      iconUrl: input.iconUrl,
    }
    await setProviderAd(db, providerAd)
    await recordAudit(db, admin, 'ai.provider_ad', 'server_settings', null, {
      enabled: providerAd.enabled,
      title: providerAd.title || null,
    })
    return { providerAd }
  })

  app.patch('/admin/ai/shared-mode', async (request) => {
    const admin = await requireAdmin(request)
    const input = parse(SharedModeBody, request.body)
    await setSharedAiMode(db, input.enabled)
    await recordAudit(db, admin, 'ai.shared_mode', 'server_settings', null, { enabled: input.enabled })
    return { sharedMode: input.enabled }
  })

  app.patch('/admin/ai/recharge-url', async (request) => {
    const admin = await requireAdmin(request)
    const input = parse(RechargeUrlBody, request.body)
    await setAiRechargeUrl(db, input.url)
    await recordAudit(db, admin, 'ai.recharge_url', 'server_settings', null, {
      url: input.url || null,
    })
    return { rechargeUrl: input.url }
  })

  app.post('/admin/ai/providers', async (request) => {
    const admin = await requireAdmin(request)
    const input = parse(ProviderSchema, request.body)
    const provider = await aiService.createProvider(db, billing.SYSTEM_AI_OWNER_ID, input)
    await recordAudit(db, admin, 'ai.provider.create', 'ai_provider', provider.id, {
      name: provider.name,
      model: provider.model,
    })
    return { provider }
  })

  app.patch<{ Params: { id: string } }>('/admin/ai/providers/:id', async (request) => {
    const admin = await requireAdmin(request)
    const input = parse(ProviderPatchSchema, request.body)
    const provider = await aiService.updateProvider(db, billing.SYSTEM_AI_OWNER_ID, request.params.id, input)
    await recordAudit(db, admin, 'ai.provider.update', 'ai_provider', request.params.id, {
      name: provider.name,
    })
    return { provider }
  })

  app.delete<{ Params: { id: string } }>('/admin/ai/providers/:id', async (request) => {
    const admin = await requireAdmin(request)
    await aiService.deleteProvider(db, billing.SYSTEM_AI_OWNER_ID, request.params.id)
    await recordAudit(db, admin, 'ai.provider.delete', 'ai_provider', request.params.id)
    return { ok: true }
  })

  app.post(
    '/admin/ai/providers/models',
    { preHandler: rateLimit({ max: 20, windowMs: 60_000 }) },
    async (request) => {
      await requireAdmin(request)
      const input = parse(ProviderModelsSchema, request.body)
      return { models: await aiService.listProviderModels(input) }
    },
  )

  app.get<{ Params: { id: string } }>('/admin/ai/providers/:id/models', async (request) => {
    await requireAdmin(request)
    const row = await aiRepo.findProvider(db, request.params.id)
    if (!row || row.owner_id !== billing.SYSTEM_AI_OWNER_ID) throw err.notFound('服务商不存在')
    return {
      models: await aiService.listProviderModels({
        baseUrl: row.base_url,
        apiKey: await aiService.resolveServerApiKey(db, row, row.model),
      }),
    }
  })

  /** 用某一把 Key 拉模型列表，并把拉到的模型记成这把 Key 的绑定 */
  app.post<{ Params: { id: string; keyId: string } }>(
    '/admin/ai/providers/:id/keys/:keyId/models',
    { preHandler: rateLimit({ max: 20, windowMs: 60_000 }) },
    async (request) => {
      await requireAdmin(request)
      return await aiService.syncProviderKeyModels(
        db,
        billing.SYSTEM_AI_OWNER_ID,
        request.params.id,
        request.params.keyId,
      )
    },
  )

  app.post(
    '/admin/ai/providers/test',
    { preHandler: rateLimit({ max: 20, windowMs: 60_000 }) },
    async (request) => {
      await requireAdmin(request)
      const input = parse(TestProviderSchema, request.body)
      return await aiService.testProvider(input)
    },
  )

  app.post<{ Params: { id: string } }>(
    '/admin/ai/providers/:id/test',
    { preHandler: rateLimit({ max: 20, windowMs: 60_000 }) },
    async (request) => {
      await requireAdmin(request)
      const input = parse(ProviderStoredTestSchema, request.body)
      return await aiService.testStoredProvider(db, billing.SYSTEM_AI_OWNER_ID, request.params.id, {
        baseUrl: input.baseUrl,
        model: input.model,
        keyId: input.keyId,
      })
    },
  )

  app.post<{ Params: { id: string } }>('/admin/ai/providers/:id/balance', async (request) => {
    await requireAdmin(request)
    return {
      provider: await aiService.refreshProviderBalance(db, billing.SYSTEM_AI_OWNER_ID, request.params.id),
    }
  })

  app.get('/admin/ai/balances', async (request) => {
    await requireAdmin(request)
    const query = parse(PageQuery, request.query)
    return await billing.listBalances(db, query.page, adminService.PAGE_SIZE)
  })

  app.post<{ Params: { userId: string } }>('/admin/ai/balances/:userId', async (request) => {
    const admin = await requireAdmin(request)
    const input = parse(BalanceAdjustBody, request.body)
    const user = await usersRepo.findById(db, request.params.userId)
    if (!user || user.is_bot === 1) throw err.notFound('用户不存在')
    const balance = await billing.adjustBalance(db, user.id, input.delta)
    await recordAudit(db, admin, 'ai.balance.adjust', 'user', user.id, {
      delta: input.delta,
      balance,
      username: user.username,
    })
    return { userId: user.id, balance }
  })

  /* ------------------------------ AI 用量 ------------------------------ */

  app.get('/admin/ai/usage', async (request) => {
    await requireAdmin(request)
    const query = parse(AiUsageQuery, request.query)
    return await adminService.aiUsageOverview(db, query.window)
  })

  /* ------------------------------ 审计日志 ------------------------------ */

  app.get('/admin/audit', async (request) => {
    await requireAdmin(request)
    const query = parse(PageQuery, request.query)
    return await adminService.listAudit(db, query.page)
  })
}
