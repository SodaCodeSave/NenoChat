import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import multipart from '@fastify/multipart'
import fastifyStatic from '@fastify/static'
import { API_PREFIX, MAX_UPLOAD_FILE_BYTES } from '@nenochat/shared'
import { env } from './env'
import { dataDir, getDb, initDb } from './db'
import { applyCors } from './http/plugins/cors'
import { applyErrorHandler } from './http/plugins/errors'
import { registerAuthPlugin } from './http/plugins/auth'
import { healthRoutes } from './http/routes/health'
import { serverInfoRoutes } from './http/routes/server-info'
import { authRoutes } from './http/routes/auth'
import { userRoutes } from './http/routes/users'
import { conversationRoutes } from './http/routes/conversations'
import { messageRoutes } from './http/routes/messages'
import { syncRoutes } from './http/routes/sync'
import { aiRoutes } from './http/routes/ai'
import { agentRoutes } from './http/routes/agent'
import { fileRoutes } from './http/routes/files'
import { postRoutes } from './http/routes/posts'
import { stickerRoutes } from './http/routes/stickers'
import { searchRoutes } from './http/routes/search'
import { contactRoutes } from './http/routes/contacts'
import { settingsRoutes } from './http/routes/settings'
import { imageGenerationRoutes } from './http/routes/image-generation'
import { voiceSettingsRoutes } from './http/routes/voice-settings'
import { connectorRoutes } from './http/routes/connectors'
import { webSearchRoutes } from './http/routes/web-search'
import { mcpServerRoutes } from './http/routes/mcp-servers'
import { skillRoutes } from './http/routes/skills'
import { adminRoutes } from './http/routes/admin'
import { imManagementRoutes, qqWebhookRoutes } from './http/routes/im'
import { registerImWorker } from './im/worker'
import type { QqSocketFactory } from './im/qq-gateway'
import type { QqScanService } from './im/qq-scan'
import { worldRoutes } from './http/routes/world'
import { registerWs } from './ws/server'
import { initConnectorRuntime } from './connectors/bootstrap'
import { startProactiveScheduler } from './services/proactive-service'
import { startRssScheduler } from './services/rss-service'
import { startMomentsScheduler } from './services/moment-ai-service'
import { startGroupAiScheduler } from './services/group-ai-service'
import { startAttachmentReclaimer } from './services/attachment-gc'
import { startHousekeepingCron } from './services/housekeeping'
import { startWorldScheduler } from './services/world-scheduler'

export async function buildApp(options: {
  qqFetch?: typeof fetch
  qqSocket?: QqSocketFactory
  qqScanConnect?: ConstructorParameters<typeof QqScanService>[1]
  qqScanNow?: () => number
  weixinFetch?: typeof fetch
  weixinScanNow?: () => number
} = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
      transport:
        env.NODE_ENV === 'development'
          ? { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } }
          : undefined,
    },
    trustProxy: true,
    bodyLimit: 4 * 1024 * 1024,
  })

  // 打开数据库并跑迁移，失败即启动失败（快速失败优于半可用）
  await initDb()

  // 连接器运行时：注册内置插件并按服务端开关加载外部插件
  await initConnectorRuntime(getDb())

  // 允许「带 JSON content-type 但没有 body」的请求（常见的 DELETE/POST 空体场景）
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const text = typeof body === 'string' ? body : ''
    if (text.trim().length === 0) {
      done(null, undefined)
      return
    }
    try {
      done(null, JSON.parse(text))
    } catch (e) {
      done(e as Error)
    }
  })

  applyCors(app)
  applyErrorHandler(app)

  await registerAuthPlugin(app)

  // 上传：multipart 必须在 fileRoutes 之前注册（它给 request 装上 .file()）
  await app.register(multipart, {
    limits: { fileSize: MAX_UPLOAD_FILE_BYTES, files: 1, fields: 6, parts: 10 },
    throwFileSizeLimit: true,
  })

  // 静态文件挂在根 scope（/files/），不能进 /api/v1，否则存进库的 URL 要跟着变
  const filesRoot = path.join(dataDir(), 'files')
  fs.mkdirSync(filesRoot, { recursive: true })
  await app.register(fastifyStatic, {
    root: filesRoot,
    prefix: '/files/',
    decorateReply: false,
    cacheControl: true,
    maxAge: '365d',
    immutable: true,
    setHeaders(reply) {
      // 图片要被 web 端跨源引用
      reply.header('Cross-Origin-Resource-Policy', 'cross-origin')
    },
  })

  // 管理面板（apps/admin 构建产物）。目录不存在就不挂载——只跑 API 的部署
  // 不受影响；hash 路由意味着只需要正确送达 index.html，无需 SPA fallback。
  const adminRoot = env.ADMIN_DIST_DIR
    ? path.resolve(env.ADMIN_DIST_DIR)
    : path.resolve(fileURLToPath(new URL('../public/admin', import.meta.url)))
  if (fs.existsSync(path.join(adminRoot, 'index.html'))) {
    // 面板与 API 同源，CSP 锁到 self：即便注入成功也加载不了外部脚本，
    // 配合 access token 只存内存，XSS 偷不到能长期续期的 refresh token
    const ADMIN_CSP = [
      "default-src 'none'",
      "script-src 'self'",
      // Vue 的行内 style 属性（过渡、动态样式）需要 unsafe-inline
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join('; ')
    const adminSecurityHeaders = (reply: FastifyReply): void => {
      reply.header('Content-Security-Policy', ADMIN_CSP)
      reply.header('X-Frame-Options', 'DENY')
      reply.header('X-Content-Type-Options', 'nosniff')
      reply.header('Referrer-Policy', 'no-referrer')
    }
    await app.register(fastifyStatic, {
      root: adminRoot,
      prefix: '/admin/',
      decorateReply: false,
      setHeaders(reply, filePath) {
        adminSecurityHeaders(reply)
        // 入口 HTML 不能缓存，否则发版后浏览器拿旧壳；带内容哈希的 assets 随便缓存
        if (filePath.endsWith('.html')) {
          reply.header('Cache-Control', 'no-cache')
        } else {
          reply.header('Cache-Control', 'public, max-age=31536000, immutable')
        }
      },
    })
    app.get('/admin', (_request, reply) => {
      adminSecurityHeaders(reply)
      return reply.redirect('/admin/')
    })
  }

  await app.register(healthRoutes)
  await app.register(
    async (scope) => {
      await scope.register(authRoutes)
      await scope.register(userRoutes)
      await scope.register(conversationRoutes)
      await scope.register(messageRoutes)
      await scope.register(syncRoutes)
      await scope.register(aiRoutes)
      await scope.register(agentRoutes)
      await scope.register(fileRoutes)
      await scope.register(postRoutes)
      await scope.register(stickerRoutes)
      await scope.register(searchRoutes)
      await scope.register(contactRoutes)
      await scope.register(settingsRoutes)
      await scope.register(imageGenerationRoutes)
      await scope.register(voiceSettingsRoutes)
      await scope.register(connectorRoutes)
      await scope.register(webSearchRoutes)
      await scope.register(mcpServerRoutes)
      await scope.register(skillRoutes)
      await scope.register(worldRoutes)
      await scope.register(adminRoutes)
      await scope.register(imManagementRoutes, { connect: options.qqScanConnect, now: options.qqScanNow,
        weixinFetch: options.weixinFetch, weixinNow: options.weixinScanNow })
      await scope.register(qqWebhookRoutes)
    },
    { prefix: API_PREFIX },
  )

  await app.register(serverInfoRoutes, { prefix: API_PREFIX })
  await registerWs(app)
  registerImWorker(app, getDb(), options.qqFetch ?? fetch, options.qqSocket, options.weixinFetch ?? fetch)

  // 主动消息调度：由服务端统一判定与生成，多端看到的是同一条
  const stopProactive = await startProactiveScheduler(app, getDb())
  // 角色在动态广场的活动：点赞、评论、自己发一条
  const stopMoments = await startMomentsScheduler(app, getDb())
  // 群聊里角色自己的主动开口
  const stopGroupAi = await startGroupAiScheduler(app, getDb())
  // RSS 素材池：只拉取入库，供主动消息挑话题
  const stopRss = startRssScheduler(app, getDb())
  // 无人引用的附件与磁盘孤儿文件，定时回收
  const stopAttachmentGc = await startAttachmentReclaimer(getDb())
  // 过期变更日志 / 令牌 / 群决策与卡死生成的例行清理
  const stopHousekeeping = await startHousekeepingCron(getDb())
  // 世界时钟：到点到岗、班次封账与工资结算
  const stopWorld = startWorldScheduler(app, getDb())
  app.addHook('onClose', async () => {
    stopWorld()
    stopProactive()
    stopMoments()
    stopGroupAi()
    stopRss()
    stopAttachmentGc()
    stopHousekeeping()
  })

  return app
}
