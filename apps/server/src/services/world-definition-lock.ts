import { one, type DB } from '../db'

// Structural changes serialize independently of the clock and wallet operations.
export async function lockWorldDefinition(tx: DB, worldId: string): Promise<void> {
  await one(tx, 'SELECT pg_advisory_xact_lock(91490, hashtext(?))', [worldId])
}
