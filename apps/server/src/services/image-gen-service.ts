import { ulid, SenderType, MessageType } from '@nenochat/shared'
import type { ChatToolDef, ImageGenerationSettings, ImageGenerationSettingsPatch } from '@nenochat/shared'
import type { DB } from '../db'
import * as aiRepo from '../db/repo/ai'
import * as imageRepo from '../db/repo/image-generation'
import { decryptSecret, encryptSecret, maskSecret } from '../util/crypto'
import { err } from '../util/errors'
import { saveUpload } from './file-service'
import { appendSystemMessage } from './message-service'

export const GENERATE_IMAGE_TOOL = 'generate_image'

const IMAGE_TOOL_DEF: ChatToolDef = {
  type: 'function',
  function: {
    name: GENERATE_IMAGE_TOOL,
    description:
      '按用户的描述生成一张图片并直接发到当前对话里。用户要求画图、生成图片、配图、插图、海报、写真时调用；传入清晰的画面描述 prompt。',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: '画面描述：主体、风格、构图、色彩等，越具体越好',
        },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
}

/** 图像生成调用点：复用当前对话的生成归属，落库时挂到正确的消息上 */
export interface ImageGenCallContext {
  conversationId: string
  ownerId: string
  generationId: string
  personaId?: string
  model?: string
  itemIndex: number
  totalSegments: number
}

export interface ImageToolset {
  tools: ChatToolDef[]
  call: (name: string, argsJson: string, ctx: ImageGenCallContext) => Promise<string>
  labelOf: (name: string) => string
  enabled: boolean
}

/** provider 模式：绑定该图像模型的 Key 优先，兜底 Key 垫后，同优先级按最久未用轮转 */
function pickKeyForImage(keys: aiRepo.ProviderKeyRow[], model: string): aiRepo.ProviderKeyRow | null {
  const bound: aiRepo.ProviderKeyRow[] = []
  const fallback: aiRepo.ProviderKeyRow[] = []
  for (const key of keys) {
    if (key.enabled !== 1 || !key.api_key_enc) continue
    const models = aiRepo.parseKeyModels(key.models_json)
    if (models.length === 0) fallback.push(key)
    else if (models.includes(model)) bound.push(key)
  }
  const order = (a: aiRepo.ProviderKeyRow, b: aiRepo.ProviderKeyRow): number =>
    a.priority - b.priority || (a.last_used_at ?? 0) - (b.last_used_at ?? 0)
  return [...bound.sort(order), ...fallback.sort(order)][0] ?? null
}

interface Endpoint {
  baseUrl: string
  apiKey: string
  model: string
  size: string
  quality: string
}

/** 解析出这次生成真正用的 baseUrl / 密钥 / 模型名；配置不全时抛错交给工具层兜底 */
async function resolveEndpoint(db: DB, ownerId: string): Promise<Endpoint> {
  const row = await imageRepo.readImageSettings(db, ownerId)
  if (!row || row.enabled !== 1) throw err.validation('图像生成未启用')

  const model = row.model || 'gpt-image-1'
  const size = row.size || '1024x1024'
  const quality = row.quality || 'medium'

  if (row.provider_id) {
    const provider = await aiRepo.findProvider(db, row.provider_id)
    if (!provider || provider.owner_id !== ownerId) throw err.validation('所选服务商不存在')
    const keys = await aiRepo.listProviderKeys(db, provider.id)
    const key = pickKeyForImage(keys, model)
    let apiKey = key ? decryptSecret(key.api_key_enc) : ''
    if (!apiKey && provider.api_key_enc) apiKey = decryptSecret(provider.api_key_enc)
    if (key) void aiRepo.touchProviderKey(db, key.id).catch(() => undefined)
    return { baseUrl: provider.base_url, apiKey, model, size, quality }
  }

  if (!row.base_url) throw err.validation('请先在设置里配置图像生成 API 地址')
  const apiKey = row.api_key_enc ? decryptSecret(row.api_key_enc) : ''
  return { baseUrl: row.base_url, apiKey, model, size, quality }
}

/** OpenAI 兼容图像接口：拿到 b64_json 直接用，拿到 url 再下载一次 */
async function requestImage(endpoint: Endpoint, prompt: string): Promise<Buffer> {
  const url = `${endpoint.baseUrl.replace(/\/+$/, '')}/images/generations`
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: endpoint.model,
      prompt,
      size: endpoint.size,
      quality: endpoint.quality,
      n: 1,
      response_format: 'b64_json',
    }),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`上游 ${response.status}：${detail.slice(0, 300) || response.statusText}`)
  }
  const payload = (await response.json()) as { data?: Array<{ b64_json?: string; url?: string }> }
  const item = payload.data?.[0]
  if (item?.b64_json) return Buffer.from(item.b64_json, 'base64')
  if (item?.url) {
    const imageRes = await fetch(item.url)
    if (!imageRes.ok) throw new Error(`下载图片失败：${imageRes.status}`)
    return Buffer.from(await imageRes.arrayBuffer())
  }
  throw new Error('上游没有返回图片数据')
}

function detectImageMime(buffer: Buffer): string {
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return 'image/jpeg'
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  if (buffer.subarray(0, 3).toString('ascii') === 'GIF') return 'image/gif'
  return 'image/png'
}

function extOfMime(mime: string): string {
  if (mime === 'image/jpeg') return 'jpg'
  if (mime === 'image/webp') return 'webp'
  if (mime === 'image/gif') return 'gif'
  return 'png'
}

/** 供 runToolLoop 挂到 genTools：未配置或停用时返回空工具集，模型看不到这个工具 */
export async function buildImageToolset(db: DB, ownerId: string): Promise<ImageToolset> {
  const row = await imageRepo.readImageSettings(db, ownerId)
  const enabled = Boolean(row && row.enabled === 1)

  const call = async (name: string, argsJson: string, ctx: ImageGenCallContext): Promise<string> => {
    if (name !== GENERATE_IMAGE_TOOL) return `没有名为「${name}」的图像工具。`
    let prompt = ''
    try {
      prompt = String((JSON.parse(argsJson || '{}') as { prompt?: unknown }).prompt ?? '').trim()
    } catch {
      /* 参数不合法时留空，走下面的校验 */
    }
    if (!prompt) return '图像生成失败：缺少画面描述 prompt。'

    try {
      const endpoint = await resolveEndpoint(db, ctx.ownerId)
      const buffer = await requestImage(endpoint, prompt)
      const mime = detectImageMime(buffer)
      const attachment = await saveUpload(db, {
        userId: ctx.ownerId,
        buffer,
        filename: `generated-${ulid()}.${extOfMime(mime)}`,
        mime,
        kind: 'file',
      })
      await appendSystemMessage(db, {
        conversationId: ctx.conversationId,
        senderType: SenderType.Ai,
        type: MessageType.Image,
        content: '',
        meta: {
          ai: {
            generationId: ctx.generationId,
            index: ctx.itemIndex,
            model: ctx.model,
            personaId: ctx.personaId,
            totalSegments: ctx.totalSegments,
          },
          attachments: [
            {
              id: attachment.id,
              kind: 'image',
              filename: attachment.filename,
              mime: attachment.mime,
              size: attachment.size,
              width: attachment.width,
              height: attachment.height,
              url: attachment.url,
            },
          ],
        },
        aiGenerationId: ctx.generationId,
        aiIndex: ctx.itemIndex,
      })
      return '图片已生成并发送到对话里。简短告诉用户图片已画好即可，不要复述画面描述。'
    } catch (e) {
      return `图像生成失败：${e instanceof Error ? e.message : '未知错误'}`
    }
  }

  return {
    tools: enabled ? [IMAGE_TOOL_DEF] : [],
    call,
    labelOf: (name) => (name === GENERATE_IMAGE_TOOL ? '生成图片' : name),
    enabled,
  }
}

/* --------------------------- 设置接口的服务方法 --------------------------- */

/** 下拉框用的服务商列表：只给 id 和名字，不泄露密钥 */
export async function listImageProviders(db: DB, ownerId: string): Promise<Array<{ id: string; name: string }>> {
  const rows = await aiRepo.listProviders(db, ownerId)
  return rows.map((row) => ({ id: row.id, name: row.name }))
}

export async function getImageSettings(db: DB, ownerId: string): Promise<ImageGenerationSettings> {
  const row = await imageRepo.readImageSettings(db, ownerId)
  return imageRepo.mapImageSettings(row, (enc) => (enc ? maskSecret(decryptSecret(enc)) : null))
}

/** 保存设置：密钥留空表示沿用旧值；provider 模式忽略手填地址和密钥 */
export async function saveImageSettings(
  db: DB,
  ownerId: string,
  patch: ImageGenerationSettingsPatch,
): Promise<ImageGenerationSettings> {
  const current = await imageRepo.readImageSettings(db, ownerId)
  const mode = patch.mode ?? (current?.provider_id ? 'provider' : 'custom')
  const providerId = mode === 'provider' ? (patch.providerId ?? current?.provider_id ?? null) : null

  if (mode === 'provider' && !providerId) throw err.validation('请选择一个服务商')
  if (mode === 'custom' && patch.baseUrl !== undefined && !patch.baseUrl.trim()) {
    throw err.validation('请填写 API 地址')
  }

  let apiKeyEnc = current?.api_key_enc ?? null
  if (patch.apiKey !== undefined && patch.apiKey.trim()) {
    apiKeyEnc = encryptSecret(patch.apiKey.trim())
  }
  if (mode === 'custom' && !apiKeyEnc) throw err.validation('请填写 API Key')

  await imageRepo.writeImageSettings(db, {
    userId: ownerId,
    providerId,
    baseUrl: mode === 'custom' ? (patch.baseUrl?.trim() ?? current?.base_url ?? '') : '',
    apiKeyEnc: mode === 'custom' ? apiKeyEnc : current?.api_key_enc ?? null,
    model: patch.model?.trim() || current?.model || 'gpt-image-1',
    size: patch.size ?? (current?.size as ImageGenerationSettings['size']) ?? '1024x1024',
    quality: patch.quality ?? (current?.quality as ImageGenerationSettings['quality']) ?? 'medium',
    enabled: patch.enabled ?? (current ? current.enabled !== 0 : false),
  })
  return getImageSettings(db, ownerId)
}

/** 连通性测试：用当前配置真发一张最小图，成功与否都写回 last_test_* */
export async function testImageSettings(db: DB, ownerId: string): Promise<ImageGenerationSettings> {
  let message = '连接成功，图片接口可用'
  let ok = true
  try {
    const endpoint = await resolveEndpoint(db, ownerId)
    await requestImage(endpoint, 'a small red circle on white background')
  } catch (e) {
    ok = false
    message = e instanceof Error ? e.message : '未知错误'
  }
  await imageRepo.recordImageTest(db, ownerId, ok, message)
  return getImageSettings(db, ownerId)
}
