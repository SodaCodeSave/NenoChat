import { z } from 'zod'

/**
 * 用户设置增量更新；未传字段保持原值。
 * 外观类偏好（theme/accent/sendKey/reduceMotion/fontScale/density）跟账号走：
 * 客户端本地先生效再异步回写，换设备登录按服务端值覆盖本地镜像。
 */
export const UserSettingsPatchSchema = z.object({
  theme: z.enum(['light', 'dark', 'system']).optional(),
  accent: z.string().max(32).optional(),
  sendKey: z.enum(['enter', 'ctrl+enter']).optional(),
  reduceMotion: z.boolean().optional(),
  /** 消息正文字号倍率：0.9 小 / 1 标准 / 1.12 大 / 1.25 特大 */
  fontScale: z.number().min(0.85).max(1.4).optional(),
  /** 界面密度：compact 收窄消息与会话列表的行距 */
  density: z.enum(['cozy', 'compact']).optional(),
  chatBgUrl: z.string().max(512).nullable().optional(),
  chatBgAccent: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, '主色应为 #rrggbb 格式')
    .nullable()
    .optional(),
  /** 角色扮演总开关，跟账号走：关掉后这个客户端只做 Agent 对话 */
  roleplayEnabled: z.boolean().optional(),
  /** NenoWorld（Beta）总开关，跟账号走：换设备登录也是同一个状态 */
  nenoWorldEnabled: z.boolean().optional(),
  /** 启动落点：page:messages|contacts|moments|world、ai:<会话id>，null 表示沿用上次会话 */
  startupTarget: z
    .string()
    .max(128)
    .regex(/^(page:(messages|contacts|moments|world)|ai:[A-Za-z0-9_-]+)$/, '启动落点格式无效')
    .nullable()
    .optional(),
  /** 世界行为细分开关，同样跟账号走 */
  worldRoutinesEnabled: z.boolean().optional(),
  worldFullShiftWage: z.boolean().optional(),
  worldEventCleanup: z.boolean().optional(),
  worldNpcCustomers: z.boolean().optional(),
  worldGossip: z.boolean().optional(),
  worldNeedsEnabled: z.boolean().optional(),
})
export type UserSettingsPatch = z.infer<typeof UserSettingsPatchSchema>
