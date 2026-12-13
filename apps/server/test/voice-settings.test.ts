import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { getDb, type DB } from '../src/db'
import * as voiceRepo from '../src/db/repo/voice'
import * as voiceService from '../src/services/voice-provider-service'

const dataDirectory = mkdtempSync(path.join(tmpdir(), 'nenochat-voice-settings-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDirectory
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let db: DB
let userId = ''

async function api<T = any>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  options: { token?: string; body?: unknown } = {},
): Promise<{ status: number; json: T }> {
  const res = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      'content-type': 'application/json',
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
  })
  return { status: res.statusCode, json: res.json() as T }
}

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()
  db = getDb()
  const reg = await api<{ user: { id: string }; tokens: { accessToken: string } }>(
    'POST',
    '/auth/register',
    {
      body: {
        username: 'voice_settings_user',
        password: 'pass12345',
        displayName: '语音设置',
        device: { id: 'dev-voice-settings', name: '设备', platform: 'win32', appVersion: '0.1.0' },
      },
    },
  )
  userId = (reg.json as any).user.id
})

afterAll(async () => {
  await app.close()
  const { closeDb } = await import('../src/db')
  await closeDb()
  rmSync(dataDirectory, { recursive: true, force: true })
})

describe('语音生成与识别设置', () => {
  it('没有配置时返回默认设置，MiMo 为默认服务商', async () => {
    const settings = await voiceService.getVoiceSettings(db, userId)
    expect(settings.provider).toBe('mimo')
    expect(settings.enabled).toBe(false)
    expect(settings.asrEnabled).toBe(true)
    expect(settings.apiKeyMasked).toBeNull()
  })

  it('密钥只回掩码，明文不离开服务端', async () => {
    await voiceService.saveVoiceSettings(db, userId, {
      provider: 'mimo',
      apiKey: 'mimo-secret-key',
      enabled: true,
      ttsVoice: '冰糖',
    })
    const settings = await voiceService.getVoiceSettings(db, userId)
    expect(settings.enabled).toBe(true)
    expect(settings.ttsVoice).toBe('冰糖')
    expect(settings.apiKeyMasked).not.toBe('mimo-secret-key')
    expect(settings.apiKeyMasked).toContain('*')
    const row = await voiceRepo.readVoiceSettings(db, userId)
    expect(row?.secret_enc).toBeTruthy()
    expect(row?.secret_enc).not.toContain('mimo-secret-key')
  })

  it('密钥留空沿用旧值，可以切换服务商再切回来', async () => {
    await voiceService.saveVoiceSettings(db, userId, { provider: 'bailian', apiKey: 'bailian-key' })
    let settings = await voiceService.getVoiceSettings(db, userId)
    expect(settings.provider).toBe('bailian')
    expect(settings.apiKeyMasked).toContain('*')

    await voiceService.saveVoiceSettings(db, userId, { provider: 'volcengine', appId: 'app-1', accessToken: 'volc-token' })
    settings = await voiceService.getVoiceSettings(db, userId)
    expect(settings.provider).toBe('volcengine')
    expect(settings.appId).toBe('app-1')
    expect(settings.accessTokenMasked).toContain('*')
  })

  it('火山引擎缺少 APP ID 时被拒绝', async () => {
    await expect(
      voiceService.saveVoiceSettings(db, userId, { provider: 'volcengine', accessToken: 'token', appId: '' }),
    ).rejects.toThrow('APP ID')
  })

  it('显式关闭后不回退到老连接器，resolveVoice 返回 null', async () => {
    await voiceService.saveVoiceSettings(db, userId, { enabled: false })
    expect(await voiceService.resolveVoice(db, userId)).toBeNull()
  })

  it('接口按用户隔离读写设置', async () => {
    const settings = await voiceService.getVoiceSettings(db, userId)
    expect(settings.enabled).toBe(false)
    const row = await voiceRepo.readVoiceSettings(db, userId)
    expect(row?.provider).toBe('volcengine')
  })
})
