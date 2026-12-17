/**
 * 一级导航的层级编号：转场方向按编号大小走，数字越大越靠右。
 * 返回 null 表示子页面（角色编辑、会话设置等），不参与跨层转场，直接替换。
 */
export function navTier(path: string): number | null {
  const clean = path.split(/[?#]/)[0] ?? ''
  if (clean === '/' || clean.startsWith('/c/')) return 0
  if (clean === '/contacts' || clean.startsWith('/contacts/')) return 1
  if (clean === '/moments' || clean.startsWith('/moments/')) return 2
  if (clean === '/world' || clean.startsWith('/world/')) return 3
  if (clean === '/settings' || /^\/settings\/[^/]+$/.test(clean)) return 4
  return null
}

export type NavTransitionName = '' | 'nav-forward' | 'nav-back'

/** 同一层级内或任一侧是子页面时不给过渡名，保持原来的直切 */
export function navTransitionName(from: string, to: string): NavTransitionName {
  const before = navTier(from)
  const after = navTier(to)
  if (before === null || after === null || before === after) return ''
  return after > before ? 'nav-forward' : 'nav-back'
}
