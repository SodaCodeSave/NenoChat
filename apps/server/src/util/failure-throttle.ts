/**
 * 失败冷却：某个键（角色 + 日期）失败后，冷却期内直接跳过，不再重试。
 *
 * 定时扫描是按分钟跑的，上游报错时如果每次都重试，会变成「每分钟一次付费调用」。
 * 这里只做进程内节流，多实例各自计一份，够用且不引入额外表。
 */
export class FailureThrottle {
  private readonly failedAt = new Map<string, number>()

  constructor(private readonly cooldownMs: number) {}

  /** 冷却期内返回 true，调用方应直接跳过 */
  shouldSkip(key: string, now = Date.now()): boolean {
    const at = this.failedAt.get(key)
    if (at === undefined) return false
    if (now - at >= this.cooldownMs) {
      this.failedAt.delete(key)
      return false
    }
    return true
  }

  recordFailure(key: string, now = Date.now()): void {
    this.failedAt.set(key, now)
    if (this.failedAt.size > 500) this.prune(now)
  }

  /** 成功后清掉记录，正常路径不受影响 */
  clear(key: string): void {
    this.failedAt.delete(key)
  }

  /** 清掉早就过期的键，避免长期运行后 Map 无限增长 */
  prune(now = Date.now()): void {
    for (const [key, at] of this.failedAt) {
      if (now - at >= this.cooldownMs) this.failedAt.delete(key)
    }
  }

  get size(): number {
    return this.failedAt.size
  }
}
