import type { FastifyInstance } from 'fastify'
import { VoiceSettingsPatchSchema } from '@nenochat/shared'
import { getDb } from '../../db'
import { parse } from '../plugins/validate'
import { requireUserId } from '../plugins/auth'
import * as voiceService from '../../services/voice-provider-service'

export async function voiceSettingsRoutes(app: FastifyInstance): Promise<void> {
  const db = getDb()

  app.get('/voice-settings', async (request) => {
    const userId = await requireUserId(request)
    return { settings: await voiceService.getVoiceSettings(db, userId) }
  })

  app.patch('/voice-settings', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(VoiceSettingsPatchSchema, request.body)
    return { settings: await voiceService.saveVoiceSettings(db, userId, input) }
  })

  app.post('/voice-settings/test', async (request) => {
    const userId = await requireUserId(request)
    return { settings: await voiceService.testVoiceSettings(db, userId) }
  })
}
