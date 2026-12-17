import type { ImMessageSource } from './entities'

/** IM 连接适配器对应的展示平台名 */
export function imPlatformName(adapter: ImMessageSource['adapter']): string {
  return adapter === 'weixin' ? '微信' : 'QQ'
}
