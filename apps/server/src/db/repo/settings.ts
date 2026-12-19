import type { NotificationSettings, UserSettings } from '@nenochat/shared'
import { one, run, type DB } from '../index'
import { now } from '../../util/clock'

export interface UserSettingsRow {
  user_id: string
  theme: string
  accent: string
  font_scale: number
  density: string
  send_key: string
  locale: string
  reduce_motion: number
  chat_bg_url: string | null
  chat_bg_accent: string | null
  /** 角色扮演总开关：0 表示这个账号只用 Agent 对话 */
  roleplay_enabled: number
  /** NenoWorld（Beta）总开关：0 表示用户彻底关掉了这个功能 */
  neno_world_enabled: number
  /** 启动落点：page:<键> 或 ai:<会话id>；NULL 沿用上次会话 */
  startup_target: string | null
  /** 以下五项是开着 NenoWorld 时的行为细分开关 */
  world_routines_enabled: number
  world_full_shift_wage: number
  world_event_cleanup: number
  world_npc_customers: number
  world_gossip: number
  world_needs_enabled: number
  updated_at: number
}

export interface NotificationSettingsRow {
  user_id: string
  desktop_enabled: number
  sound_enabled: number
  show_preview: number
  dm_level: string
  group_level: string
  dnd_enabled: number
  dnd_start: string
  dnd_end: string
  timezone: string
  updated_at: number
}

export function mapUserSettings(row: UserSettingsRow): UserSettings {
  return {
    theme: row.theme as UserSettings['theme'],
    accent: row.accent,
    fontScale: row.font_scale,
    density: row.density === 'compact' ? 'compact' : 'cozy',
    sendKey: row.send_key === 'ctrl+enter' ? 'ctrl+enter' : 'enter',
    locale: row.locale,
    reduceMotion: row.reduce_motion === 1,
    chatBgUrl: row.chat_bg_url,
    chatBgAccent: row.chat_bg_accent,
    roleplayEnabled: row.roleplay_enabled !== 0,
    nenoWorldEnabled: row.neno_world_enabled !== 0,
    startupTarget: row.startup_target ?? null,
    worldRoutinesEnabled: row.world_routines_enabled !== 0,
    worldFullShiftWage: row.world_full_shift_wage !== 0,
    worldEventCleanup: row.world_event_cleanup !== 0,
    worldNpcCustomers: row.world_npc_customers !== 0,
    worldGossip: row.world_gossip !== 0,
    worldNeedsEnabled: row.world_needs_enabled !== 0,
  }
}

/** 世界行为开关：世界服务按这份配置决定「开着的时候怎么做」 */
export interface WorldBehavior {
  /** AI 按作息自主走动 */
  routines: boolean
  /** 离开工作地点只暂停、窗口走完按整班发薪 */
  fullShiftWage: boolean
  /** 事件表按保留期自动清理 */
  eventCleanup: boolean
  /** 规则驱动的 NPC 顾客 */
  npcCustomers: boolean
  /** 对话落成可被听见的事件，并在相遇时转述 */
  gossip: boolean
  /** AI 会饿会困，会自己找吃的回家睡 */
  needs: boolean
}

export const DEFAULT_WORLD_BEHAVIOR: WorldBehavior = {
  routines: true,
  fullShiftWage: true,
  eventCleanup: true,
  npcCustomers: true,
  gossip: true,
  needs: true,
}

/** 读世界行为开关；没建档就按默认（全开）处理，别把功能误关 */
export async function readWorldBehavior(db: DB, userId: string): Promise<WorldBehavior> {
  const row = await one<{
    world_routines_enabled: number
    world_full_shift_wage: number
    world_event_cleanup: number
    world_npc_customers: number
    world_gossip: number
    world_needs_enabled: number
  }>(
    db,
    `SELECT world_routines_enabled, world_full_shift_wage, world_event_cleanup,
            world_npc_customers, world_gossip, world_needs_enabled
       FROM user_settings WHERE user_id = ?`,
    [userId],
  )
  if (!row) return DEFAULT_WORLD_BEHAVIOR
  return {
    routines: row.world_routines_enabled !== 0,
    fullShiftWage: row.world_full_shift_wage !== 0,
    eventCleanup: row.world_event_cleanup !== 0,
    npcCustomers: row.world_npc_customers !== 0,
    gossip: row.world_gossip !== 0,
    needs: row.world_needs_enabled !== 0,
  }
}

export function mapNotificationSettings(row: NotificationSettingsRow): NotificationSettings {
  return {
    desktopEnabled: row.desktop_enabled === 1,
    soundEnabled: row.sound_enabled === 1,
    showPreview: row.show_preview === 1,
    dmLevel: row.dm_level as NotificationSettings['dmLevel'],
    groupLevel: row.group_level as NotificationSettings['groupLevel'],
    dndEnabled: row.dnd_enabled === 1,
    dndStart: row.dnd_start,
    dndEnd: row.dnd_end,
    timezone: row.timezone,
  }
}

/** 首次访问时补齐默认行，保证后续读取永远有值 */
export async function ensureUserSettings(db: DB, userId: string): Promise<UserSettingsRow> {
  const inserted = await one<UserSettingsRow>(
    db,
    `INSERT INTO user_settings (user_id, theme, accent, font_scale, density, send_key, locale, reduce_motion, updated_at)
     VALUES (?, 'system', 'blue', 1.0, 'cozy', 'enter', 'zh-CN', 0, ?)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [userId, now()],
  )
  if (inserted) return inserted
  const existing = await one<UserSettingsRow>(db, 'SELECT * FROM user_settings WHERE user_id = ?', [userId])
  if (!existing) throw new Error('读取用户设置失败')
  return existing
}

export async function ensureNotificationSettings(db: DB, userId: string): Promise<NotificationSettingsRow> {
  const inserted = await one<NotificationSettingsRow>(
    db,
    `INSERT INTO notification_settings
       (user_id, desktop_enabled, sound_enabled, show_preview, dm_level, group_level,
        dnd_enabled, dnd_start, dnd_end, timezone, updated_at)
     VALUES (?, 1, 1, 1, 'all', 'mentions', 0, '23:00', '08:00', 'Asia/Shanghai', ?)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [userId, now()],
  )
  if (inserted) return inserted
  const existing = await one<NotificationSettingsRow>(db, 'SELECT * FROM notification_settings WHERE user_id = ?', [
    userId,
  ])
  if (!existing) throw new Error('读取通知设置失败')
  return existing
}

export async function updateUserSettings(db: DB, userId: string, patch: Partial<UserSettings>): Promise<UserSettingsRow> {
  const current = await ensureUserSettings(db, userId)
  const row = await one<UserSettingsRow>(
    db,
    `UPDATE user_settings
     SET theme = ?, accent = ?, font_scale = ?, density = ?, send_key = ?, locale = ?,
         reduce_motion = ?, chat_bg_url = ?, chat_bg_accent = ?, roleplay_enabled = ?, neno_world_enabled = ?,
         startup_target = ?,
         world_routines_enabled = ?, world_full_shift_wage = ?, world_event_cleanup = ?,
         world_npc_customers = ?, world_gossip = ?, world_needs_enabled = ?, updated_at = ?
     WHERE user_id = ?
     RETURNING *`,
    [
      patch.theme ?? current.theme,
      patch.accent ?? current.accent,
      patch.fontScale ?? current.font_scale,
      patch.density ?? current.density,
      patch.sendKey ?? current.send_key,
      patch.locale ?? current.locale,
      patch.reduceMotion === undefined ? current.reduce_motion : patch.reduceMotion ? 1 : 0,
      // 背景两列可空：显式区分「未传（保持原值）」与「传 null（清除）」，不能用 ??
      patch.chatBgUrl === undefined ? current.chat_bg_url : patch.chatBgUrl,
      patch.chatBgAccent === undefined ? current.chat_bg_accent : patch.chatBgAccent,
      patch.roleplayEnabled === undefined ? current.roleplay_enabled : patch.roleplayEnabled ? 1 : 0,
      patch.nenoWorldEnabled === undefined ? current.neno_world_enabled : patch.nenoWorldEnabled ? 1 : 0,
      // 与背景两列同理：显式 null 表示清掉落点回退到「上次会话」
      patch.startupTarget === undefined ? current.startup_target : patch.startupTarget,
      patch.worldRoutinesEnabled === undefined
        ? current.world_routines_enabled
        : patch.worldRoutinesEnabled
          ? 1
          : 0,
      patch.worldFullShiftWage === undefined
        ? current.world_full_shift_wage
        : patch.worldFullShiftWage
          ? 1
          : 0,
      patch.worldEventCleanup === undefined
        ? current.world_event_cleanup
        : patch.worldEventCleanup
          ? 1
          : 0,
      patch.worldNpcCustomers === undefined
        ? current.world_npc_customers
        : patch.worldNpcCustomers
          ? 1
          : 0,
      patch.worldGossip === undefined ? current.world_gossip : patch.worldGossip ? 1 : 0,
      patch.worldNeedsEnabled === undefined ? current.world_needs_enabled : patch.worldNeedsEnabled ? 1 : 0,
      now(),
      userId,
    ],
  )
  if (!row) throw new Error('更新用户设置后回读失败')
  return row
}

/**
 * 聊天链路用的轻量读取：这个账号还开着角色扮演吗。
 * 默认开着——没建档的老用户行为必须与改造前一致。
 */
export async function isRoleplayEnabled(db: DB, userId: string): Promise<boolean> {
  const row = await one<{ roleplay_enabled: number }>(
    db,
    'SELECT roleplay_enabled FROM user_settings WHERE user_id = ?',
    [userId],
  )
  return row ? row.roleplay_enabled !== 0 : true
}

/** 聊天链路用的轻量读取：只问「这个用户还开着 NenoWorld 吗」 */export async function isNenoWorldEnabled(db: DB, userId: string): Promise<boolean> {
  const row = await one<{ neno_world_enabled: number }>(
    db,
    'SELECT neno_world_enabled FROM user_settings WHERE user_id = ?',
    [userId],
  )
  // 没建档就等于默认值（开着）
  return row ? row.neno_world_enabled !== 0 : true
}

export async function updateNotificationSettings(
  db: DB,
  userId: string,
  patch: Partial<NotificationSettings>,
): Promise<NotificationSettingsRow> {
  const current = await ensureNotificationSettings(db, userId)
  const bool = (v: boolean | undefined, fallback: number): number =>
    v === undefined ? fallback : v ? 1 : 0

  const row = await one<NotificationSettingsRow>(
    db,
    `UPDATE notification_settings
     SET desktop_enabled = ?, sound_enabled = ?, show_preview = ?, dm_level = ?, group_level = ?,
         dnd_enabled = ?, dnd_start = ?, dnd_end = ?, timezone = ?, updated_at = ?
     WHERE user_id = ?
     RETURNING *`,
    [
      bool(patch.desktopEnabled, current.desktop_enabled),
      bool(patch.soundEnabled, current.sound_enabled),
      bool(patch.showPreview, current.show_preview),
      patch.dmLevel ?? current.dm_level,
      patch.groupLevel ?? current.group_level,
      bool(patch.dndEnabled, current.dnd_enabled),
      patch.dndStart ?? current.dnd_start,
      patch.dndEnd ?? current.dnd_end,
      patch.timezone ?? current.timezone,
      now(),
      userId,
    ],
  )
  if (!row) throw new Error('更新通知设置后回读失败')
  return row
}
