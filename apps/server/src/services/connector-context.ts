import {
  buildPageSummaryPrompt,
  connectorModeOf,
  extractUrls,
  findBilibiliInput,
  isBilibiliUrl,
  renderBilibiliContext,
  renderFetchedPagesContext,
  renderWebSearchContext,
  shouldSearchWeb,
  type ConnectorActionMeta,
  type ConnectorConfig,
  type FetchedPageSummary,
} from '@nenochat/shared'
import type { DB } from '../db'
import * as connectorService from './connector-service'
import * as bilibiliService from './bilibili-service'

export interface ConnectorContextOptions {
  /** 总结模型通道：服务端用托管密钥；客户端模式不传（由客户端自己总结） */
  summarize?: bilibiliService.VideoSummarizer
  /** 动作开始时回调：服务端用来推送实时进度 */
  onActionStart?: (kind: ConnectorActionMeta['kind']) => void
  /** 动作成功完成时回调：带回展示用的细节 */
  onActionDone?: (action: ConnectorActionMeta) => void
}

export interface ConnectorContextResult {
  /** 天气、B 站视频与网页搜索结果 */
  context: string | null
  /** 用户消息里链接的网页正文摘要，独立 token 预算 */
  fetchContext: string | null
  /** 成功执行的连接器动作，随消息 meta 落库供界面展示 */
  actions: ConnectorActionMeta[]
}

function configOf(row: { config: string }): ConnectorConfig {
  try {
    const parsed = JSON.parse(row.config || '{}') as ConnectorConfig
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * 为一次 AI 回复准备连接器上下文（关键词模式）。
 * 只处理调用方式为 keyword 的连接器：工具模式由 connector-tools 注册成 function calling。
 * 任何一步失败都只跳过该来源，绝不让回复失败；结果只进提示词，不产生可见消息。
 */
export async function buildConnectorContext(
  db: DB,
  ownerId: string,
  text: string,
  options: ConnectorContextOptions = {},
): Promise<ConnectorContextResult> {
  const blocks: string[] = []
  const actions: ConnectorActionMeta[] = []
  let fetchContext: string | null = null

  const weather = await connectorService.enabledConnectorOfType(db, ownerId, 'heweather')
  if (weather) {
    const config = configOf(weather)
    const mentioned = /天气|气温|温度|下雨|降雨|晴天|阴天|预报|几度|穿什么/.test(text)
    if (connectorModeOf(config) === 'keyword' && (config.weatherAlways || (config.weatherOnMention && mentioned))) {
      const action: ConnectorActionMeta = { kind: 'weather' }
      options.onActionStart?.('weather')
      try {
        const block = await connectorService.fetchHeweather(weather)
        if (block) {
          blocks.push(block)
          actions.push(action)
        }
      } catch {
        /* 天气失败不阻断回复 */
      } finally {
        options.onActionDone?.(action)
      }
    }
  }

  const bilibili = await connectorService.enabledConnectorOfType(db, ownerId, 'bilibili')
  const videoInput = bilibili && connectorModeOf(configOf(bilibili)) === 'keyword' ? findBilibiliInput(text) : null
  if (videoInput) {
    try {
      options.onActionStart?.('bilibili')
      const material = await bilibiliService.prepareVideoMaterial(db, ownerId, videoInput)
      if (material) {
        if (options.summarize) {
          await bilibiliService.ensureVideoSummary(db, ownerId, material, options.summarize)
        }
        blocks.push(renderBilibiliContext(material))
        const action: ConnectorActionMeta = { kind: 'bilibili', detail: material.video.title }
        actions.push(action)
        options.onActionDone?.(action)
      }
    } catch {
      /* 抓取或总结失败不阻断对话 */
    }
  }

  // 只抓当前这条用户消息里的非 B 站链接，最多 3 条；B 站链接走上面的视频流程
  const searchRow = await connectorService.enabledConnectorOfType(db, ownerId, 'deepseek_search')
  const keywordSearch = searchRow !== null && connectorModeOf(configOf(searchRow)) === 'keyword'
  const pageUrls = keywordSearch
    ? extractUrls(text)
        .filter((url) => !isBilibiliUrl(url))
        .slice(0, 3)
    : []
  if (pageUrls.length > 0 && options.summarize && searchRow) {
    try {
      options.onActionStart?.('fetch')
      connectorService.takeRateLimit(`ai-fetch:${ownerId}`, 20, 60_000)
      const summaries: FetchedPageSummary[] = []
      for (const url of pageUrls) {
        try {
          const page = await connectorService.fetchDeepSeekPage(searchRow, url)
          const summarized = await options.summarize(buildPageSummaryPrompt(page))
          summaries.push({
            url: page.url,
            title: page.title,
            summary: summarized.text.trim() || page.content,
          })
        } catch {
          /* 单条抓取/总结失败不影响其他链接 */
        }
      }
      fetchContext = renderFetchedPagesContext(summaries) || null
      if (summaries.length > 0) {
        const action: ConnectorActionMeta = {
          kind: 'fetch',
          detail: `${summaries.length} 个网页`,
        }
        actions.push(action)
        options.onActionDone?.(action)
      }
    } catch {
      /* 连接器不可用或限流时静默跳过 */
    }
  }

  // 明确检索意图：走用户已启用的 DeepSeek 搜索
  if (keywordSearch && searchRow && shouldSearchWeb(text)) {
    try {
      options.onActionStart?.('web_search')
      connectorService.takeRateLimit(`ai-search:${ownerId}`, 20, 60_000)
      const results = await connectorService.searchDeepSeek(searchRow, text)
      const block = renderWebSearchContext(text, results)
      if (block) {
        blocks.push(block)
        const action: ConnectorActionMeta = { kind: 'web_search' }
        actions.push(action)
        options.onActionDone?.(action)
      }
    } catch {
      /* 搜索失败降级为不注入 */
    }
  }

  return {
    context: blocks.length > 0 ? blocks.join('\n\n') : null,
    fetchContext,
    actions,
  }
}
