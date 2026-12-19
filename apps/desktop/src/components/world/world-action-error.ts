import { ApiError } from '@/api/http'

// Only exact, known server messages are displayed: arbitrary error text may contain secrets.
const reasons: Record<string, string> = {
  '玩家余额不足': '余额不足，请先查看余额后再试。',
  '挂牌条件已变化，请刷新后确认': '挂牌条件已变化，请刷新后重新确认。',
  '租约已变化，请刷新后确认': '租约已变化，请刷新后重新确认。',
  '租约已到期，请先续租': '租约已到期，请先手动续租。',
  '该地点已认领': '地点已被认领，请刷新后选择其他挂牌。',
  '地点未挂牌': '地点已不再挂牌，请刷新后重新选择。',
  '地点仍是角色住址，不能认领': '地点仍是角色住址，请先修改住所。',
  '地点已有店铺': '地点已有店铺，请刷新查看。',
  '地点已成为角色住址，无法开业': '地点已成为角色住址，请先修改住所。',
  '请选择本世界的 AI 角色': '请选择当前世界的 AI 角色。',
  '尚无有效的店铺提案': '还没有有效的店铺方案，请在聊天中请角色提出方案后刷新。',
  '住所或人物不存在': '住所或人物不可用，请刷新后重新选择。',
  '共同住所状态已变更，请刷新后重试': '同住状态已变化，请刷新后查看。',
  '物品数量不足': '物品数量不足，请刷新后检查数量。',
  '已确认的共同住所不存在': '共同住所不可用，请刷新后查看状态。',
}

export function worldActionError(error: unknown): string {
  if (!(error instanceof ApiError)) return '操作未完成，请稍后重试。'
  if (['VALIDATION', 'CONFLICT', 'NOT_FOUND'].includes(error.code) && Object.hasOwn(reasons, error.message)) return reasons[error.message]!
  switch (error.code) {
    case 'UNAUTHENTICATED':
    case 'TOKEN_EXPIRED': return '登录已失效，请重新登录后重试。'
    case 'FORBIDDEN': return '没有权限执行此操作，请检查当前账号。'
    case 'RATE_LIMITED': return '操作太频繁，请稍后重试。'
    default: return '操作未完成，请稍后重试。'
  }
}
