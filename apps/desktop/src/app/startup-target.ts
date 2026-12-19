/**
 * 启动落点解析：把 user_settings 的 startupTarget 字符串翻译成路由路径。
 * 该设置跟账号走、各设备共用；开关或会话失效时返回 null，由调用方回退旧行为。
 */

export interface StartupTargetContext {
  /** 角色扮演总开关：关掉后通讯录、动态与世界都不可达 */
  roleplayEnabled: boolean
  /** NenoWorld 总开关：关掉后世界页不可达 */
  nenoWorldEnabled: boolean
  /** 当前账号可见的会话 id 集合，用来校验 ai:<id> 是否还存在 */
  conversationIds: ReadonlySet<string>
}

/** 页面键到路由的映射；开关校验单独做，避免把 UI 状态塞进映射表 */
const PAGE_ROUTES: Record<string, string> = {
  messages: '/',
  contacts: '/contacts',
  moments: '/moments',
  world: '/world',
}

function pageReachable(key: string, ctx: StartupTargetContext): boolean {
  if (key === 'messages') return true
  if (!ctx.roleplayEnabled) return false
  if (key === 'world') return ctx.nenoWorldEnabled
  return key === 'contacts' || key === 'moments'
}

/** 解析落点；无设置、格式不对、页面不可达或会话已删都返回 null */
export function startupTargetPath(
  target: string | null | undefined,
  ctx: StartupTargetContext,
): string | null {
  if (!target) return null
  if (target.startsWith('page:')) {
    const key = target.slice('page:'.length)
    return pageReachable(key, ctx) ? (PAGE_ROUTES[key] ?? null) : null
  }
  if (target.startsWith('ai:')) {
    const id = target.slice('ai:'.length)
    return id && ctx.conversationIds.has(id) ? `/c/${id}` : null
  }
  return null
}
