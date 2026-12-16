import {
  SenderType,
  extractVoiceMarker,
  stripStickerMarkers,
  ulid,
  type AttachmentRef,
  type ConnectorActionMeta,
  type Message,
  type MessageMeta,
} from '@nenochat/shared'
import fs from 'node:fs'
import path from 'node:path'
import { dataDir, type DB } from '../db'
import * as attachmentsRepo from '../db/repo/attachments'
import * as voiceProvider from './voice-provider-service'
import { saveUpload } from './file-service'
import { appendSystemMessage } from './message-service'

/**
 * AI 语音消息管线。
 *
 * 两条触发路径都落在分条落库这一步：
 * 1. 工具模式：模型调用 send_voice 工具登记要念出来的话；
 * 2. 概率模式：语音设置配置 voiceProbability，掷骰命中就把该分条转成语音。
 * 任一环节失败都降级为普通文字，绝不丢回复。
 */

export interface VoicePlan {
  /** 该分条是否要转成语音 */
  voice: boolean
  /** 分条里是否写了 [[voice]] 标记（哪怕没有连接器，标记也要从正文里剥掉） */
  marked: boolean
  /** 去掉标记后的正文（无论是否转语音都返回，供降级为文字时使用） */
  text: string
}

/**
 * 决定一条 AI 分条是否转语音：先看 [[voice]] 标记，
 * 再按语音设置的概率掷骰；没有启用语音服务时一律按文字处理。
 */
export async function planVoiceSegment(
  db: DB,
  ownerId: string | null,
  rawContent: string,
): Promise<VoicePlan> {
  const { voice: marked, text } = extractVoiceMarker(rawContent)
  const clean = stripStickerMarkers(text).trim()
  if (!clean) return { voice: false, marked: false, text: '' }
  if (!ownerId) return { voice: false, marked, text: clean }

  const runtime = await voiceProvider.resolveVoice(db, ownerId)
  if (!runtime) return { voice: false, marked, text: clean }

  // 工具模式下语音只由 send_voice 工具触发，标记与概率都不再生效
  if (runtime.mode === 'tool') return { voice: false, marked, text: clean }

  if (marked) return { voice: true, marked: true, text: clean }

  if (runtime.voiceProbability > 0 && Math.random() < runtime.voiceProbability) {
    return { voice: true, marked, text: clean }
  }
  return { voice: false, marked, text: clean }
}

export interface AppendVoiceMessageInput {
  conversationId: string
  ownerId: string
  text: string
  generationId: string
  memoryGenerationId?: string
  index: number
  personaId?: string
  model?: string
  totalSegments?: number
  proactive?: boolean
  /** 本次回复用过的连接器动作，随 meta 落库（与文字分条同一形态） */
  connector?: ConnectorActionMeta[]
  clientNonce?: string | null
}

/**
 * 合成语音并落库为一条语音消息。
 * 合成或保存失败返回 null，由调用方降级为文字消息。
 */
export async function appendVoiceMessage(
  db: DB,
  input: AppendVoiceMessageInput,
): Promise<Message | null> {
  try {
    const runtime = await voiceProvider.resolveVoice(db, input.ownerId)
    if (!runtime) return null
    voiceProvider.takeRateLimit(`tts:${input.ownerId}`, 20, 60_000)

    const audio = await voiceProvider.synthesizeVoice(runtime, input.text)
    const attachment = await saveUpload(db, {
      userId: input.ownerId,
      buffer: audio.bytes,
      filename: `mimo-voice-${ulid()}.wav`,
      mime: audio.mime,
      kind: 'file',
    })
    const duration = voiceProvider.wavDurationSeconds(audio.bytes)

    const meta: MessageMeta = {
      ai: {
        generationId: input.generationId,
        index: input.index,
        model: input.model,
        personaId: input.personaId,
        totalSegments: input.totalSegments,
        ...(input.proactive ? { proactive: true } : {}),
        ...(input.connector?.length ? { connector: input.connector } : {}),
      },
      attachments: [
        {
          id: attachment.id,
          kind: 'voice',
          filename: attachment.filename,
          mime: audio.mime,
          size: audio.bytes.length,
          duration: Math.round(duration * 10) / 10,
          url: attachment.url,
        },
      ],
    }

    return await appendSystemMessage(db, {
      conversationId: input.conversationId,
      senderType: SenderType.Ai,
      type: 'voice',
      content: input.text,
      meta,
      aiGenerationId: input.generationId,
      memoryGenerationId: input.memoryGenerationId,
      aiIndex: input.index,
      clientNonce: input.clientNonce ?? null,
    })
  } catch {
    // 合成失败只降级为文字，不打断整轮回复
    return null
  }
}

/**
 * 用户语音消息转写：取消息里的音频附件跑一遍 ASR。
 * 没启用语音服务、格式不支持、上游失败一律返回空串，语音消息本身照常保留。
 */
export async function transcribeVoiceMessage(
  db: DB,
  ownerId: string,
  attachments: AttachmentRef[] | undefined,
): Promise<string> {
  const voice = attachments?.find((item) => item.kind === 'voice')
  if (!voice) return ''
  try {
    const row = await attachmentsRepo.findById(db, voice.id)
    if (!row) return ''
    const bytes = await fs.promises.readFile(path.join(dataDir(), 'files', row.storage_key))
    const runtime = await voiceProvider.resolveVoice(db, ownerId)
    if (!runtime?.asrEnabled) return ''
    const text = await voiceProvider.transcribeVoice(runtime, {
      base64: bytes.toString('base64'),
      mime: voice.mime || row.mime,
    })
    return text?.trim() ?? ''
  } catch {
    return ''
  }
}
