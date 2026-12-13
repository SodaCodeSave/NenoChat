import type { FastifyInstance } from 'fastify'
import { ImageGenerationSettingsPatchSchema } from '@nenochat/shared'
import { getDb } from '../../db'
import { parse } from '../plugins/validate'
import { requireUserId } from '../plugins/auth'
import * as imageService from '../../services/image-gen-service'

export async function imageGenerationRoutes(app: FastifyInstance): Promise<void> {
  const db = getDb()

  app.get('/image-generation', async (request) => {
    const userId = await requireUserId(request)
    const [settings, providers] = await Promise.all([
      imageService.getImageSettings(db, userId),
      imageService.listImageProviders(db, userId),
    ])
    return { settings, providers }
  })

  app.patch('/image-generation', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(ImageGenerationSettingsPatchSchema, request.body)
    return { settings: await imageService.saveImageSettings(db, userId, input) }
  })

  app.post('/image-generation/test', async (request) => {
    const userId = await requireUserId(request)
    return { settings: await imageService.testImageSettings(db, userId) }
  })
}
