import type { ConnectorRuntime } from './types'

/**
 * 进程内连接器注册表。
 *
 * 只存已加载成功的运行时：外部插件加载失败或被开关停用时不会出现在这里，
 * 调用方拿到 null 就按「不可用」处理。注册表本身不碰数据库与网络。
 */

const runtimes = new Map<string, ConnectorRuntime>()

export function registerRuntime(runtime: ConnectorRuntime): void {
  runtimes.set(runtime.id, runtime)
}

export function unregisterRuntime(id: string): ConnectorRuntime | null {
  const runtime = runtimes.get(id) ?? null
  runtimes.delete(id)
  return runtime
}

export function getRuntime(id: string): ConnectorRuntime | null {
  return runtimes.get(id) ?? null
}

/** 内置插件优先，其次按工具顺序，最后按 id 稳定排序 */
export function listRuntimes(): ConnectorRuntime[] {
  return [...runtimes.values()].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'builtin' ? -1 : 1
    if (a.toolOrder !== b.toolOrder) return a.toolOrder - b.toolOrder
    return a.id.localeCompare(b.id)
  })
}

export function builtinRuntimes(): ConnectorRuntime[] {
  return listRuntimes().filter((runtime) => runtime.kind === 'builtin')
}

export function externalRuntimes(): ConnectorRuntime[] {
  return listRuntimes().filter((runtime) => runtime.kind === 'external')
}

/** 关键词模式的执行顺序：内置连接器保持原有先后，外部插件排在后面 */
export function listKeywordRuntimes(): ConnectorRuntime[] {
  return listRuntimes()
    .filter((runtime) => typeof runtime.keyword === 'function')
    .sort((a, b) => a.keywordPriority - b.keywordPriority || a.id.localeCompare(b.id))
}

/** 仅测试使用：清空注册表 */
export function resetRegistry(): void {
  runtimes.clear()
}
