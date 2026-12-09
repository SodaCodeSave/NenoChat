import { Cron } from 'croner'
import type { FastifyBaseLogger, FastifyInstance } from 'fastify'
import type { DB } from '../db'
import { reconcileAllWorlds } from './world-service'

/**
 * 世界时钟对齐：每分钟把所有世界的班次推一遍。
 * 只处理「到期节点」（到岗、封账、结算），不做逐 tick 模拟；
 * 用户在线时的读路径也会对齐一次，所以关掉这个定时器不会丢工资，只是晚一点结。
 */
const WORLD_CLOCK_CRON = '* * * * *'

export function startWorldScheduler(app: FastifyInstance, db: DB): () => void {
  const log: FastifyBaseLogger = app.log

  const job = new Cron(WORLD_CLOCK_CRON, async () => {
    try {
      const result = await reconcileAllWorlds(db)
      if (result.settled > 0) {
        log.info({ worlds: result.worlds, settled: result.settled }, '[world] 结算了离线期间的工资')
      }
    } catch (e) {
      // 世界对齐失败不能影响服务端其它任务
      log.warn({ err: e }, '[world] 班次对齐失败')
    }
  })

  return () => job.stop()
}
