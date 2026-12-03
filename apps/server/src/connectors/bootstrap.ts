import type { DB } from '../db'
import { registerBuiltinConnectors } from '../services/connector-builtins'
import { loadExternalPlugins, type LoadPluginsResult } from './loader'

/**
 * 连接器运行时初始化。
 *
 * 内置插件每次启动都无条件注册（幂等）；外部插件受服务端开关控制，
 * 关闭时只清空运行时、保留安装文件。任何插件加载失败都不影响启动。
 */
export async function initConnectorRuntime(db: DB): Promise<LoadPluginsResult> {
  registerBuiltinConnectors()
  return await loadExternalPlugins(db)
}

/** 后台开关切换后重新加载外部插件 */
export async function reloadExternalConnectors(db: DB): Promise<LoadPluginsResult> {
  return await loadExternalPlugins(db)
}
