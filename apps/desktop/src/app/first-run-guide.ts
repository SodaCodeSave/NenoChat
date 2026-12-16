import type { AiGlobalSettings } from '@nenochat/shared'

type ModelSettings = Pick<AiGlobalSettings, 'defaultModel' | 'defaultModelProviderId'>

export function firstRunKey(serverId: string, userId: string): string {
  return `nenochat.first-run.${JSON.stringify([serverId, userId])}`
}

export function readFirstRunDismissed(key: string): boolean {
  try { return localStorage.getItem(key) === '1' } catch { return false }
}

export function dismissFirstRun(key: string): void {
  try { localStorage.setItem(key, '1') } catch { /* 私密模式下仍允许离开 */ }
}

/** 与旧 Neno 助手无关；设置接口不可用时不拦截登录，原样进入主界面。 */
export async function firstRunGuidePath(options: {
  serverId: string
  userId: string
  aiEnabled: boolean | undefined
  readSettings: () => Promise<ModelSettings>
  readManagedMode: () => Promise<boolean>
  isCurrent: () => boolean
}): Promise<string | null> {
  const { serverId, userId, aiEnabled, readSettings, readManagedMode, isCurrent } = options
  if (!serverId || !userId || aiEnabled === false || !isCurrent()) return null
  if (readFirstRunDismissed(firstRunKey(serverId, userId))) return null
  try {
    const [settings, managedMode] = await Promise.all([readSettings(), readManagedMode()])
    if (!isCurrent() || managedMode || (settings.defaultModel && settings.defaultModelProviderId)) return null
    return '/onboarding'
  } catch {
    return null
  }
}
