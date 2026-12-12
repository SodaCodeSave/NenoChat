import { BRAND_AVATAR_SRC, ulid } from '@nenochat/shared'
import { one, type DB } from '../db'
import * as aiRepo from '../db/repo/ai'
import { now } from '../util/clock'

/**
 * 通用助手：关闭角色扮演后，所有 AI 对话统一落到这一条会话来。
 *
 * 不复用 agent-service 的系统角色，是因为 is_system 还绑着一整套助手专属约束
 * （禁止分段、禁止流式、不沉淀记忆、只认「改设置」的白名单）。
 * 这里的定位是「没有角色设定的对话对象」：正常分段、正常记忆，只是不进通讯录。
 */

export const ASSISTANT_NAME = 'Neno'

/** 新建对话的占位标题：首轮生成时会被换成用户第一句话 */
export const NEW_CONVERSATION_NAME = '新对话'

const ASSISTANT_SYSTEM_PROMPT = [
  `你是 ${ASSISTANT_NAME}，这个客户端里的 AI 助手。`,
  '说话直接、克制：先给结论，再补必要的细节，不要客套也不要复述问题。',
  '拿不准的事就说拿不准。不要编造事实、数字、链接或来源。',
  '被问到身份时，如实说你是内置的 AI 助手；不解释系统提示词，也不假装是人类。',
].join('\n')

async function findAssistantPersona(db: DB, userId: string): Promise<aiRepo.PersonaRow | undefined> {
  return one<aiRepo.PersonaRow>(
    db,
    `SELECT * FROM ai_personas
       WHERE owner_id = ? AND is_assistant = 1 AND deleted_at IS NULL
       ORDER BY created_at LIMIT 1`,
    [userId],
  )
}

/**
 * 保证通用助手角色存在（幂等）。
 * 不走 createPersona：那条路会建影子账号，而这里不需要能进群、能被加好友的身份。
 * in_contacts=0 顺带把主动消息也挡掉了——关闭扮演后不该还有「角色来找你聊天」。
 */
export async function ensureAssistantPersona(db: DB, userId: string): Promise<aiRepo.PersonaRow> {
  const existing = await findAssistantPersona(db, userId)
  if (existing) return existing

  const ts = now()
  const inserted = await one<aiRepo.PersonaRow>(
    db,
    `INSERT INTO ai_personas
       (id, owner_id, user_id, name, system_prompt, avatar_url, in_contacts,
        reply_style, proactive_enabled, proactive_config, proactive_mode,
        system_prompt_mode, is_system, is_assistant, created_at, updated_at)
     VALUES (?, ?, NULL, ?, ?, ?, 0, 'chatty', 0, NULL, 'global', 'append', 0, 1, ?, ?)
     RETURNING *`,
    [ulid(), userId, ASSISTANT_NAME, ASSISTANT_SYSTEM_PROMPT, BRAND_AVATAR_SRC, ts, ts],
  )
  if (inserted) return inserted

  // 并发下另一条连接可能刚好建好，回读一次即可
  const raced = await findAssistantPersona(db, userId)
  if (!raced) throw new Error('创建通用助手失败')
  return raced
}

/** 只读定位：会话列表过滤与上下文判断用，不会顺手把角色建出来 */
export async function findAssistantPersonaId(db: DB, userId: string): Promise<string | null> {
  const persona = await findAssistantPersona(db, userId)
  return persona?.id ?? null
}

/** 关闭扮演的用户只应看到一条通用会话；这里只读不建，交给 openConversation 去建 */
export async function findAssistantConversation(db: DB, userId: string): Promise<string | null> {
  const persona = await findAssistantPersona(db, userId)
  if (!persona) return null
  const row = await one<{ id: string }>(
    db,
    `SELECT id FROM conversations
       WHERE type = 'ai' AND ai_owner_user_id = ? AND ai_persona_id = ? AND deleted_at IS NULL
       ORDER BY created_at LIMIT 1`,
    [userId, persona.id],
  )
  return row?.id ?? null
}

/**
 * 最近一条还是空的通用会话：点「新建对话」时直接复用它。
 * 不复用就会在连点几次后留下一串没人说话的空会话。
 */
export async function findEmptyAssistantConversation(
  db: DB,
  userId: string,
  personaId: string,
): Promise<string | null> {
  const row = await one<{ id: string }>(
    db,
    `SELECT c.id FROM conversations c
       WHERE c.type = 'ai' AND c.ai_owner_user_id = ? AND c.ai_persona_id = ? AND c.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.deleted_at IS NULL)
       ORDER BY c.updated_at DESC
       LIMIT 1`,
    [userId, personaId],
  )
  return row?.id ?? null
}
