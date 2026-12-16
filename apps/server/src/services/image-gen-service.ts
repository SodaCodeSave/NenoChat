import fs from 'node:fs'
import path from 'node:path'
import {
  ulid,
  SenderType,
  MessageType,
  findImagePreset,
  extractImageMarkers,
  matchesTriggerKeywords,
  renderImageBlock,
} from '@nenochat/shared'
import type {
  ChatToolDef,
  ImageGenerationSettings,
  ImageGenerationSettingsPatch,
  ImagePreset,
} from '@nenochat/shared'
import { dataDir, type DB } from '../db'
import * as aiRepo from '../db/repo/ai'
import * as imageRepo from '../db/repo/image-generation'
import { decryptSecret, encryptSecret, maskSecret } from '../util/crypto'
import { err } from '../util/errors'
import { saveUpload } from './file-service'
import { appendSystemMessage } from './message-service'

export const GENERATE_IMAGE_TOOL = 'generate_image'

/** 只有全局开关打开时才把外貌参数暴露给模型，关掉后模型根本看不到它 */
function buildImageToolDef(appearanceEnabled: boolean): ChatToolDef {
  return {
    type: 'function',
    function: {
      name: GENERATE_IMAGE_TOOL,
      description: appearanceEnabled
        ? '按用户的描述生成一张图片并直接发到当前对话里。用户要求画图、生成图片、配图、插图、海报、写真时调用；传入清晰的画面描述 prompt。画当前角色本人、立绘或写真时includeAppearance传 true（会把角色外貌设定与参考图一起用上），画风景、物品或无关内容时传 false；不传则按设置里的默认策略。'
        : '按用户的描述生成一张图片并直接发到当前对话里。用户要求画图、生成图片、配图、插图、海报、写真时调用；传入清晰的画面描述 prompt。',
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description: '画面描述：主体、风格、构图、色彩等，越具体越好',
          },
          ...(appearanceEnabled
            ? {
                includeAppearance: {
                  type: 'boolean',
                  description:
                    '是否把当前角色的外貌设定与参考图用进画面；只在画角色本人、立绘或写真时需要',
                },
              }
            : {}),
        },
        required: ['prompt'],
        additionalProperties: false,
      },
    },
  }
}

/** 图像生成调用点：复用当前对话的生成归属，落库时挂到正确的消息上 */
export interface ImageGenCallContext {
  conversationId: string
  ownerId: string
  generationId: string
  memoryGenerationId?: string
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
  triggerMode: 'tool' | 'keyword'
}

/** 关键词模式且命中触发词（或强制每次）时，返回要注入提示词的生图说明块 */
export function imageKeywordBlock(settings: ImageGenerationSettings, userText: string): string {
  if (!settings.enabled || settings.triggerMode !== 'keyword') return ''
  if (!matchesTriggerKeywords(userText, settings.keywords, settings.keywordAlways)) return ''
  return renderImageBlock(settings.keywords, settings.keywordAlways)
}

/** 供落库时调用：解析正文里的生图标记，逐条生成图片消息，返回剥离标记后的正文 */
export async function deliverTaggedImages(
  db: DB,
  ctx: ImageGenCallContext,
  content: string,
): Promise<{ text: string; count: number }> {
  const { prompts, text } = extractImageMarkers(content)
  if (prompts.length === 0) return { text, count: 0 }
  let count = 0
  for (const prompt of prompts) {
    try {
      await deliverImage(db, ctx, prompt, undefined, count)
      count += 1
    } catch {
      /* 单张失败不影响其余标记与正文 */
    }
  }
  return { text, count }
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
  preset: ImagePreset
  baseUrl: string
  apiKey: string
  model: string
  size: string
  quality: string
}

/** 解析出这次生成真正用的协议预设、地址、密钥与模型名；配置不全时抛错交给工具层兜底 */
async function resolveEndpoint(db: DB, ownerId: string): Promise<Endpoint> {
  const row = await imageRepo.readImageSettings(db, ownerId)
  if (!row || row.enabled !== 1) throw err.validation('图像生成未启用')

  const preset = findImagePreset(row.preset).id
  const model = row.model || findImagePreset(preset).model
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
    return { preset, baseUrl: provider.base_url, apiKey, model, size, quality }
  }

  if (!row.base_url) throw err.validation('请先在设置里配置图像生成 API 地址')
  const apiKey = row.api_key_enc ? decryptSecret(row.api_key_enc) : ''
  return { preset, baseUrl: row.base_url, apiKey, model, size, quality }
}

function baseOf(endpoint: Endpoint): string {
  return endpoint.baseUrl.replace(/\/+$/, '')
}

/** 上游非 2xx 时把响应正文截断带进错误，方便设置页的测试连接定位问题 */
async function ensureOk(response: Response): Promise<void> {
  if (response.ok) return
  const detail = await response.text().catch(() => '')
  throw new Error(`上游 ${response.status}：${detail.slice(0, 4000) || response.statusText}`)
}

async function postJson(url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  await ensureOk(response)
  return response.json()
}

async function downloadImage(url: string): Promise<Buffer> {
  const response = await fetch(url)
  await ensureOk(response)
  return Buffer.from(await response.arrayBuffer())
}

/** OpenAI 规范响应：优先用内联 base64，只有链接时再下载一次 */
async function bufferFromDataPayload(payload: unknown): Promise<Buffer> {
  const item = (payload as { data?: Array<{ b64_json?: string; url?: string }> })?.data?.[0]
  if (item?.b64_json) return Buffer.from(item.b64_json, 'base64')
  if (item?.url) return downloadImage(item.url)
  throw new Error('上游没有返回图片数据')
}

/** OpenAI 兼容接口，同时覆盖火山方舟与阿里百炼的 compatible-mode */
async function requestOpenAiCompatible(
  endpoint: Endpoint,
  prompt: string,
  reference: ReferenceImage | null,
): Promise<Buffer> {
  // 只有 OpenAI / Azure 的 edits 接受参考图；其余兼容端忽略参考图，走纯文字生成
  if (reference && endpoint.preset === 'openai') return requestOpenAiEdit(endpoint, prompt, reference)
  const payload = await postJson(
    `${baseOf(endpoint)}/images/generations`,
    endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {},
    {
      model: endpoint.model,
      prompt,
      size: endpoint.size,
      n: 1,
      response_format: 'b64_json',
      ...(endpoint.preset === 'openai' ? { quality: endpoint.quality } : {}),
    },
  )
  return bufferFromDataPayload(payload)
}

/** gpt-image-2.6-sunburst 的图生图入口：multipart，参考图放在 image 字段里 */
async function requestOpenAiEdit(
  endpoint: Endpoint,
  prompt: string,
  reference: ReferenceImage,
): Promise<Buffer> {
  const form = new FormData()
  form.append('model', endpoint.model)
  form.append('prompt', prompt)
  form.append('image', imageBlob(reference), `reference.${extOfMime(reference.mime)}`)
  form.append('size', endpoint.size)
  form.append('n', '1')
  form.append('quality', endpoint.quality)
  const response = await fetch(`${baseOf(endpoint)}/images/edits`, {
    method: 'POST',
    headers: endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {},
    body: form,
  })
  await ensureOk(response)
  return bufferFromDataPayload(await response.json())
}

/** Azure 把模型名放进部署路径，鉴权用 api-key 头 */
async function requestAzure(
  endpoint: Endpoint,
  prompt: string,
  reference: ReferenceImage | null,
): Promise<Buffer> {
  const version = '2025-04-01-preview'
  const action = reference ? 'edits' : 'generations'
  const url = `${baseOf(endpoint)}/openai/deployments/${encodeURIComponent(endpoint.model)}/images/${action}?api-version=${version}`

  if (reference) {
    const form = new FormData()
    form.append('prompt', prompt)
    form.append('image', imageBlob(reference), `reference.${extOfMime(reference.mime)}`)
    form.append('size', endpoint.size)
    form.append('n', '1')
    form.append('quality', endpoint.quality)
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'api-key': endpoint.apiKey },
      body: form,
    })
    await ensureOk(response)
    return bufferFromDataPayload(await response.json())
  }

  const payload = await postJson(
    url,
    { 'api-key': endpoint.apiKey },
    {
      prompt,
      size: endpoint.size,
      n: 1,
      response_format: 'b64_json',
      quality: endpoint.quality,
    },
  )
  return bufferFromDataPayload(payload)
}

/** Gemini Nano Banana 走 generateContent，尺寸用画面比例，图片在 inlineData 里 */
async function requestGemini(
  endpoint: Endpoint,
  prompt: string,
  reference: ReferenceImage | null,
): Promise<Buffer> {
  const url = `${baseOf(endpoint)}/models/${encodeURIComponent(endpoint.model)}:generateContent`
  // 参考图与文字同属一轮输入：模型会把原图当素材改画，而不是从零编一张
  const parts: Array<Record<string, unknown>> = reference
    ? [
        { inline_data: { mime_type: reference.mime, data: reference.buffer.toString('base64') } },
        { text: prompt },
      ]
    : [{ text: prompt }]
  const payload = await postJson(
    url,
    endpoint.apiKey ? { 'x-goog-api-key': endpoint.apiKey } : {},
    {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        responseModalities: ['IMAGE'],
        imageConfig: { aspectRatio: endpoint.size },
      },
    },
  )
  const responseParts =
    (payload as {
      candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string }; inline_data?: { data?: string } }> } }>
    })?.candidates?.[0]?.content?.parts ?? []
  for (const part of responseParts) {
    const data = part?.inlineData?.data ?? part?.inline_data?.data
    if (data) return Buffer.from(data, 'base64')
  }
  throw new Error('上游没有返回图片数据')
}

/** 腾讯 TokenHub 生图接口只返回临时图片链接 */
async function requestHunyuan(endpoint: Endpoint, prompt: string): Promise<Buffer> {
  const url = `${baseOf(endpoint)}/wand/hunyuan-image/v3-generation`
  const payload = await postJson(
    url,
    { Authorization: `Bearer ${endpoint.apiKey}` },
    { model: endpoint.model, prompt, size: endpoint.size },
  )
  return bufferFromDataPayload(payload)
}

/** Stability 用 multipart 提交，响应可能是 JSON 内联图片，也可能是图片二进制 */
async function requestStability(
  endpoint: Endpoint,
  prompt: string,
  reference: ReferenceImage | null,
): Promise<Buffer> {
  const url = `${baseOf(endpoint)}/v2beta/stable-image/generate/${encodeURIComponent(endpoint.model || 'core')}`
  const form = new FormData()
  form.append('prompt', prompt)
  form.append('output_format', 'png')
  if (reference) {
    // 图生图模式：比例跟原图走，再指定 aspect_ratio 会和输入尺寸打架
    form.append('mode', 'image-to-image')
    form.append('image', imageBlob(reference), `reference.${extOfMime(reference.mime)}`)
    form.append('strength', '0.6')
  } else {
    form.append('aspect_ratio', endpoint.size)
  }
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${endpoint.apiKey}`,
      Accept: 'application/json',
    },
    body: form,
  })
  await ensureOk(response)
  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    const payload = (await response.json()) as { image?: string }
    if (payload.image) return Buffer.from(payload.image, 'base64')
  } else if (contentType.startsWith('image/')) {
    return Buffer.from(await response.arrayBuffer())
  }
  throw new Error('上游没有返回图片数据')
}

/** 按协议预设把请求分派到对应的实现；不支持的预设直接忽略参考图 */
async function requestImage(
  endpoint: Endpoint,
  prompt: string,
  reference: ReferenceImage | null,
): Promise<Buffer> {
  switch (endpoint.preset) {
    case 'azure':
      return requestAzure(endpoint, prompt, reference)
    case 'gemini':
      return requestGemini(endpoint, prompt, reference)
    case 'hunyuan':
      return requestHunyuan(endpoint, prompt)
    case 'stability':
      return requestStability(endpoint, prompt, reference)
    default:
      return requestOpenAiCompatible(endpoint, prompt, reference)
  }
}


/** 参考图：原图的字节与类型，图生图接口直接拿它当输入 */
interface ReferenceImage {
  buffer: Buffer
  mime: string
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

/**
 * 读角色参考图。库里存的是附件相对路径（/files/...），直接读盘；
 * 也放行 http(s) 直链，方便手工填外部图。读不到时返回 null，
 * 让生图退回纯文字描述，而不是因为一张参考图把整次生成搞挂。
 */
async function loadReferenceImage(url: string): Promise<ReferenceImage | null> {
  const trimmed = url.trim()
  if (!trimmed) return null
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const response = await fetch(trimmed)
      await ensureOk(response)
      const buffer = Buffer.from(await response.arrayBuffer())
      const headerMime = response.headers.get('content-type')?.split(';')[0]?.trim() ?? ''
      return { buffer, mime: headerMime.startsWith('image/') ? headerMime : detectImageMime(buffer) }
    }
    const prefix = '/files/'
    if (!trimmed.startsWith(prefix)) return null
    const storageKey = decodeURIComponent(trimmed.slice(prefix.length))
    if (!storageKey || storageKey.includes('..')) return null
    const buffer = await fs.promises.readFile(path.join(dataDir(), 'files', storageKey))
    return { buffer, mime: detectImageMime(buffer) }
  } catch {
    return null
  }
}

function imageBlob(reference: ReferenceImage): Blob {
  return new Blob([new Uint8Array(reference.buffer)], { type: reference.mime })
}


/** 工具模式与标记模式共用的落库实现：出图、存附件、发一条 image 消息 */
async function deliverImage(
  db: DB,
  ctx: ImageGenCallContext,
  prompt: string,
  includeAppearance: unknown,
  indexOffset = 0,
): Promise<void> {
  const settingsRow = await imageRepo.readImageSettings(db, ctx.ownerId)
  const appearanceEnabled = Boolean(settingsRow && settingsRow.enabled === 1 && settingsRow.appearance_enabled === 1)
  const appearanceDefault = settingsRow?.appearance_default === 'include' ? 'include' : 'exclude'

  const endpoint = await resolveEndpoint(db, ctx.ownerId)
  let finalPrompt = prompt
  let reference: ReferenceImage | null = null
  if (appearanceEnabled && ctx.personaId) {
    const wants =
      typeof includeAppearance === 'boolean' ? includeAppearance : appearanceDefault === 'include'
    if (wants) {
      const persona = await aiRepo.findPersona(db, ctx.personaId)
      const appearance = persona?.appearance?.trim() ?? ''
      // 参考图取不到（文件被删、外部链接失效）时不阻断生成，只退回文字描述
      if (persona?.reference_image_url) {
        reference = await loadReferenceImage(persona.reference_image_url)
      }
      if (appearance) {
        finalPrompt = `${prompt}\n\n角色外貌设定（作画时严格遵循）：${appearance}`
      }
      if (reference) {
        finalPrompt = `${finalPrompt}\n\n附带的参考图是这个角色的外貌基准：五官、发型、配色、体型保持一致，只按描述调整表情、动作与场景。`
      }
    }
  }
  const buffer = await requestImage(endpoint, finalPrompt, reference)
  const mime = detectImageMime(buffer)
  const attachment = await saveUpload(db, {
    userId: ctx.ownerId,
    buffer,
    filename: `generated-${ulid()}.${extOfMime(mime)}`,
    mime,
    kind: 'file',
  })
  const index = ctx.itemIndex + indexOffset
  await appendSystemMessage(db, {
    conversationId: ctx.conversationId,
    senderType: SenderType.Ai,
    type: MessageType.Image,
    content: '',
    meta: {
      ai: {
        generationId: ctx.generationId,
        index,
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
    memoryGenerationId: ctx.memoryGenerationId,
    aiIndex: index,
  })
}

/** 供 runToolLoop 挂到 genTools：未配置、停用或伪工具模式下返回空工具集，模型看不到这个工具 */
export async function buildImageToolset(db: DB, ownerId: string): Promise<ImageToolset> {
  const row = await imageRepo.readImageSettings(db, ownerId)
  const enabled = Boolean(row && row.enabled === 1)
  const triggerMode: 'tool' | 'keyword' = row?.trigger_mode === 'keyword' ? 'keyword' : 'tool'
  const appearanceEnabled = enabled && row?.appearance_enabled === 1
  const toolDef = buildImageToolDef(appearanceEnabled)

  const call = async (name: string, argsJson: string, ctx: ImageGenCallContext): Promise<string> => {
    if (name !== GENERATE_IMAGE_TOOL) return `没有名为「${name}」的图像工具。`
    let prompt = ''
    let includeAppearance: unknown
    try {
      const args = JSON.parse(argsJson || '{}') as { prompt?: unknown; includeAppearance?: unknown }
      prompt = String(args.prompt ?? '').trim()
      includeAppearance = args.includeAppearance
    } catch {
      /* 参数不合法时留空，走下面的校验 */
    }
    if (!prompt) return '图像生成失败：缺少画面描述 prompt。'

    try {
      await deliverImage(db, ctx, prompt, includeAppearance)
      return '图片已生成并发送到对话里。简短告诉用户图片已画好即可，不要复述画面描述。'
    } catch (e) {
      return `图像生成失败：${e instanceof Error ? e.message : '未知错误'}`
    }
  }

  return {
    tools: enabled && triggerMode === 'tool' ? [toolDef] : [],
    call,
    labelOf: (name) => (name === GENERATE_IMAGE_TOOL ? '生成图片' : name),
    enabled,
    triggerMode,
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
    preset: patch.preset ?? (current?.preset as ImageGenerationSettings['preset']) ?? 'openai',
    providerId,
    baseUrl: mode === 'custom' ? (patch.baseUrl?.trim() ?? current?.base_url ?? '') : '',
    apiKeyEnc: mode === 'custom' ? apiKeyEnc : current?.api_key_enc ?? null,
    model: patch.model?.trim() || current?.model || 'gpt-image-2.6-sunburst',
    size: patch.size ?? (current?.size as ImageGenerationSettings['size']) ?? '1024x1024',
    quality: patch.quality ?? (current?.quality as ImageGenerationSettings['quality']) ?? 'medium',
    enabled: patch.enabled ?? (current ? current.enabled !== 0 : false),
    appearanceEnabled:
      patch.appearanceEnabled ?? (current ? current.appearance_enabled !== 0 : false),
    appearanceDefault:
      patch.appearanceDefault ??
      (current?.appearance_default === 'include' ? 'include' : 'exclude'),
    triggerMode: patch.triggerMode ?? (current?.trigger_mode === 'keyword' ? 'keyword' : 'tool'),
    keywords: patch.keywords ?? imageRepo.parseKeywords(current?.keywords),
    keywordAlways:
      patch.keywordAlways ?? (current ? current.keyword_always !== 0 : false),
    revealAnimation:
      patch.revealAnimation ?? (current ? current.reveal_animation !== 0 : false),
  })
  return getImageSettings(db, ownerId)
}

/** 连通性测试：用当前配置真发一张最小图，成功与否都写回 last_test_* */
export async function testImageSettings(db: DB, ownerId: string): Promise<ImageGenerationSettings> {
  let message = '连接成功，图片接口可用'
  let ok = true
  try {
    const endpoint = await resolveEndpoint(db, ownerId)
    await requestImage(endpoint, 'a small red circle on white background', null)
  } catch (e) {
    ok = false
    message = e instanceof Error ? e.message : '未知错误'
  }
  await imageRepo.recordImageTest(db, ownerId, ok, message)
  return getImageSettings(db, ownerId)
}
