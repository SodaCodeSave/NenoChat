/**
 * 时间显示格式：24 小时制或中文 12 小时制。
 *
 * 这里刻意不引 store：时间格式化在消息渲染、会话列表、截图导出等多处被调用，
 * 走一个模块级开关避免每个调用点都去拿 pinia 实例（也便于纯函数测试）。
 * 偏好变化时由 ui store 的 applyTheme 调 configureTimeFormat 推一次。
 */
export type TimeFormat = '24h' | '12h'

let current: TimeFormat = '24h'

export function configureTimeFormat(next: TimeFormat): void {
  current = next === '12h' ? '12h' : '24h'
}

export function currentTimeFormat(): TimeFormat {
  return current
}

/**
 * 时钟部分：
 * 24 小时制 `14:05`；12 小时制 `下午 2:05`（中文习惯，不用 AM/PM）。
 */
export function formatClock(date: Date): string {
  const minutes = String(date.getMinutes()).padStart(2, '0')
  if (current === '12h') {
    const hours = date.getHours()
    const suffix = hours < 12 ? '上午' : '下午'
    const hour12 = hours % 12 === 0 ? 12 : hours % 12
    return `${suffix} ${hour12}:${minutes}`
  }
  return `${String(date.getHours()).padStart(2, '0')}:${minutes}`
}
