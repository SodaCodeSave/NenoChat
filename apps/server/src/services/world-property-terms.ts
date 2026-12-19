import type { WorldDefinition } from '@nenochat/shared'
import { run, type DB } from '../db'

/** 只记录挂牌条件；保存定义不产生交易或定时扣款。 */
export async function savePropertyTerms(db: DB, locationId: string, worldId: string, terms: WorldDefinition['locations'][number]['propertyTerms']): Promise<void> {
  await run(db, 'UPDATE world_locations SET property_mode = ?, property_amount = ?, property_period = ? WHERE id = ? AND world_id = ?', [
    terms?.mode ?? null, terms?.amount ?? null, terms?.mode === 'rent' ? terms.period ?? null : null, locationId, worldId,
  ])
}
