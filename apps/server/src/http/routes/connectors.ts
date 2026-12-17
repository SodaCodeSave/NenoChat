import type { FastifyInstance } from 'fastify'
import {
  AsrTranscribeSchema,
  BilibiliPrepareSchema,
  BilibiliQrPollSchema,
  BilibiliSummaryQuerySchema,
  BilibiliSummarySaveSchema,
  ConnectorCreateSchema,
  ConnectorFetchSchema,
  ConnectorPatchSchema,
  ConnectorPluginImportSchema,
  ConnectorSearchSchema,
  ConnectorToggleSchema,
  LinkPreviewQuerySchema,
  RssFeedCreateSchema,
  RssFeedPatchSchema,
} from '@nenochat/shared'
import { getDb } from '../../db'
import { parse } from '../plugins/validate'
import { requireAdmin, requireUserId } from '../plugins/auth'
import * as connectorService from '../../services/connector-service'
import * as webSearchService from '../../services/web-search-service'
import * as voiceSettingsService from '../../services/voice-provider-service'
import * as bilibiliService from '../../services/bilibili-service'
import * as bilibiliQrService from '../../services/bilibili-qr-service'
import * as linkPreviewService from '../../services/link-preview-service'
import * as rssService from '../../services/rss-service'
import { getExternalConnectorsEnabled } from '../../services/server-settings-service'
import { importPlugin, uninstallPlugin } from '../../connectors/loader'
import { err } from '../../util/errors'

export async function connectorRoutes(app: FastifyInstance): Promise<void> {
  const db = getDb()

  app.get('/connectors', async (request) => {
    const userId = await requireUserId(request)
    return { connectors: await connectorService.listConnectors(db, userId) }
  })

  app.post('/connectors', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(ConnectorCreateSchema, request.body)
    return { connector: await connectorService.createConnector(db, userId, input) }
  })

  app.patch<{ Params: { id: string } }>('/connectors/:id', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(ConnectorPatchSchema, request.body)
    return { connector: await connectorService.updateConnector(db, userId, request.params.id, input) }
  })

  app.delete<{ Params: { id: string } }>('/connectors/:id', async (request) => {
    const userId = await requireUserId(request)
    await connectorService.deleteConnector(db, userId, request.params.id)
    return { ok: true }
  })

  app.post<{ Params: { id: string } }>('/connectors/:id/toggle', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(ConnectorToggleSchema, request.body)
    return {
      connector: await connectorService.toggleConnector(db, userId, request.params.id, input.enabled),
    }
  })

  app.post<{ Params: { id: string } }>('/connectors/:id/test', async (request) => {
    const userId = await requireUserId(request)
    return await connectorService.testConnector(db, userId, request.params.id)
  })

  /* ------------------------ 连接器插件 ------------------------ */

  /** 插件目录：内置 + 已安装的外部连接器；importEnabled 决定界面上的导入入口是否可用 */
  app.get('/connectors/plugins', async (request) => {
    await requireUserId(request)
    const [plugins, importEnabled] = await Promise.all([
      connectorService.listConnectorPlugins(db),
      getExternalConnectorsEnabled(db),
    ])
    return { plugins, importEnabled }
  })

  /**
   * 导入外部连接器：只有管理员能装。
   * 插件在沙箱子进程里运行，服务端开关关闭时一律拒绝，并给出明确提示。
   */
  app.post('/connectors/plugins/import', { bodyLimit: 6 * 1024 * 1024 }, async (request) => {
    await requireAdmin(request)
    if (!(await getExternalConnectorsEnabled(db))) {
      throw err.forbidden('服务端已关闭外部连接器导入，请先在后台「服务器设置」里开启')
    }
    const input = parse(ConnectorPluginImportSchema, request.body)
    return { plugin: await importPlugin(db, input) }
  })

  app.delete<{ Params: { id: string } }>('/connectors/plugins/:id', async (request) => {
    await requireAdmin(request)
    await uninstallPlugin(db, request.params.id)
    return { ok: true }
  })

  /** 兼容旧客户端：网页搜索已移到 /web-search，这里转发到新的设置 */
  app.post('/connectors/search', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(ConnectorSearchSchema, request.body)
    return { results: await webSearchService.searchWeb(db, userId, input.query) }
  })

  /** 获取已启用的和风天气，供桌面端本机密钥模式注入上下文 */
  app.get('/connectors/heweather/current', async (request) => {
    const userId = await requireUserId(request)
    const row = await connectorService.enabledConnectorOfType(db, userId, 'heweather')
    if (!row) throw err.validation('还没有启用和风天气连接器')
    return { weather: await connectorService.fetchHeweather(row) }
  })

  /** 语音识别：客户端录音转文字，输入框的语音输入走这里 */
  app.post(
    '/connectors/asr/transcribe',
    // 音频走 base64，2 分钟 16k WAV 约 5MB，默认 4MB 会直接 413
    { bodyLimit: 16 * 1024 * 1024 },
    async (request) => {
      const userId = await requireUserId(request)
      const input = parse(AsrTranscribeSchema, request.body)
      await connectorService.takeRateLimit(`asr:${userId}`, 30, 60_000)
      const runtime = await voiceSettingsService.resolveVoice(db, userId)
      if (!runtime?.asrEnabled) {
        throw err.validation('还没有启用语音识别，请到「语音生成与识别」里开启')
      }
      return { text: await voiceSettingsService.transcribeVoice(runtime, input) }
    },
  )

  /** 兼容旧客户端：网页正文改走通用抓取，不再依赖任何搜索服务商 */
  app.post('/connectors/deepseek/fetch', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(ConnectorFetchSchema, request.body)
    await connectorService.takeRateLimit(`fetch:${userId}`, 20, 60_000)
    return { page: await webSearchService.fetchWebPage(input.url) }
  })

  /** 扫码登录：申请二维码，url 交给客户端本地渲染 */
  app.post('/connectors/bilibili/qrcode/generate', async (request) => {
    const userId = await requireUserId(request)
    await connectorService.takeRateLimit(`bili-qr-gen:${userId}`, 10, 60_000)
    return await bilibiliQrService.generateBilibiliQrcode(userId)
  })

  /** 扫码登录：轮询状态，成功后自动写入 Cookie 并启用 B 站连接器 */
  app.post('/connectors/bilibili/qrcode/poll', async (request) => {
    const userId = await requireUserId(request)
    await connectorService.takeRateLimit(`bili-qr-poll:${userId}`, 60, 60_000)
    const input = parse(BilibiliQrPollSchema, request.body)
    return await bilibiliQrService.pollBilibiliQrcode(db, userId, input.qrcodeKey)
  })

  /** 抓取 B 站视频信息、字幕/热评与已缓存的总结 */
  app.post('/connectors/bilibili/prepare', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(BilibiliPrepareSchema, request.body)
    const material = await bilibiliService.prepareVideoMaterial(db, userId, input.url)
    if (!material) throw err.validation('还没有启用 B 站连接器')
    return { material }
  })

  /** 本机密钥模式：客户端本地总结后回传缓存，按视频去重 */
  app.post('/connectors/bilibili/summaries', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(BilibiliSummarySaveSchema, request.body)
    await bilibiliService.saveClientSummary(db, userId, input)
    return { ok: true }
  })

  /** 卡片「查看总结」读取缓存 */
  app.get('/connectors/bilibili/summary', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(BilibiliSummaryQuerySchema, request.query)
    return await bilibiliService.getCachedSummary(db, userId, input.videoId)
  })

  /** 聊天链接卡片：服务端抓取并缓存元信息，失败返回 null 由客户端降级为纯链接 */
  app.get('/connectors/link-preview', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(LinkPreviewQuerySchema, request.query)
    return { preview: await linkPreviewService.getLinkPreview(db, userId, input.url) }
  })

  /* ------------------------ RSS 素材池 ------------------------ */

  app.get('/connectors/rss/feeds', async (request) => {
    const userId = await requireUserId(request)
    return { feeds: await rssService.listOwnedFeeds(db, userId) }
  })

  app.post('/connectors/rss/feeds', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(RssFeedCreateSchema, request.body)
    return { feed: await rssService.createOwnedFeed(db, userId, input) }
  })

  app.patch<{ Params: { id: string } }>('/connectors/rss/feeds/:id', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(RssFeedPatchSchema, request.body)
    return { feed: await rssService.updateOwnedFeed(db, userId, request.params.id, input) }
  })

  app.delete<{ Params: { id: string } }>('/connectors/rss/feeds/:id', async (request) => {
    const userId = await requireUserId(request)
    await rssService.deleteOwnedFeed(db, userId, request.params.id)
    return { ok: true }
  })

  /** 手动拉一次，用于验证地址与查看命中情况 */
  app.post<{ Params: { id: string } }>('/connectors/rss/feeds/:id/poll', async (request) => {
    const userId = await requireUserId(request)
    return { feed: await rssService.pollOwnedFeed(db, userId, request.params.id) }
  })
}
