import type { FastifyInstance } from 'fastify'
import {
  WebSearchFetchSchema,
  WebSearchQuerySchema,
  WebSearchSaveSchema,
  WebSearchToggleSchema,
} from '@nenochat/shared'
import { getDb } from '../../db'
import { parse } from '../plugins/validate'
import { requireUserId } from '../plugins/auth'
import * as webSearchService from '../../services/web-search-service'
import { takeRateLimit } from '../../services/connector-service'
import { err } from '../../util/errors'

export async function webSearchRoutes(app: FastifyInstance): Promise<void> {
  const db = getDb()

  app.get('/web-search', async (request) => {
    const userId = await requireUserId(request)
    return { setting: await webSearchService.getWebSearchSetting(db, userId) }
  })

  app.put('/web-search', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(WebSearchSaveSchema, request.body)
    return { setting: await webSearchService.saveWebSearchSetting(db, userId, input) }
  })

  app.post('/web-search/toggle', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(WebSearchToggleSchema, request.body)
    return { setting: await webSearchService.toggleWebSearch(db, userId, input.enabled) }
  })

  app.post('/web-search/test', async (request) => {
    const userId = await requireUserId(request)
    return await webSearchService.testWebSearch(db, userId)
  })

  app.post('/web-search/search', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(WebSearchQuerySchema, request.body)
    return { results: await webSearchService.searchWeb(db, userId, input.query) }
  })

  app.post('/web-search/fetch', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(WebSearchFetchSchema, request.body)
    await takeRateLimit(`web-fetch:${userId}`, 20, 60_000)
    try {
      return { page: await webSearchService.fetchWebPage(input.url) }
    } catch (e) {
      throw err.validation(e instanceof Error ? e.message : '网页抓取失败')
    }
  })
}
