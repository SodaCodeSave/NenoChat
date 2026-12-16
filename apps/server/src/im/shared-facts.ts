import { ulid } from '@nenochat/shared'
import { all, one, run, type DB } from '../db'
import { withTx } from '../db/tx'
import { err } from '../util/errors'
import { assertPersona, policy } from './store'

interface Fact { id: string; content: string }
interface Proposal extends Fact { created_at: number }

export async function readSharedSettings(db: DB, ownerId: string, personaId: string) {
  await assertPersona(db, ownerId, personaId)
  const [current, facts, proposals] = await Promise.all([
    policy(db, personaId),
    all<Fact>(db, `SELECT id, content FROM im_shared_facts
      WHERE persona_id = ? AND valid_to IS NULL ORDER BY created_at DESC, id DESC`, [personaId]),
    all<Proposal>(db, `SELECT id, content, created_at FROM im_shared_proposals
      WHERE persona_id = ? AND reviewed_at IS NULL ORDER BY created_at DESC, id DESC`, [personaId]),
  ])
  return { mode: current?.mode ?? 'isolated', publicPrompt: current?.public_prompt ?? '', facts, proposals }
}

export async function updateSharedSettings(db: DB, ownerId: string, personaId: string, input: {
  mode: 'isolated' | 'shared'
  publicPrompt: string
}) {
  await assertPersona(db, ownerId, personaId)
  await run(db, `INSERT INTO im_persona_policies (persona_id, mode, public_prompt) VALUES (?, ?, ?)
    ON CONFLICT (persona_id) DO UPDATE SET mode = EXCLUDED.mode, public_prompt = EXCLUDED.public_prompt,
    revision = im_persona_policies.revision + 1
    WHERE (im_persona_policies.mode, im_persona_policies.public_prompt)
      IS DISTINCT FROM (EXCLUDED.mode, EXCLUDED.public_prompt)`, [personaId, input.mode, input.publicPrompt])
}

export async function changeSharedFact(db: DB, ownerId: string, personaId: string, input: {
  content?: string
  replaces?: string
  proposalId?: string
}) {
  await withTx(db, async (tx) => {
    await assertPersona(tx, ownerId, personaId)
    const changedAt = Date.now()
    // Serialize publication and give every new public context a separate revision.
    await run(tx, `INSERT INTO im_persona_policies (persona_id, mode, public_prompt) VALUES (?, 'isolated', '')
      ON CONFLICT (persona_id) DO UPDATE SET revision = im_persona_policies.revision + 1`, [personaId])
    if (input.proposalId) {
      const proposal = await run(tx, `UPDATE im_shared_proposals SET reviewed_at = ?
        WHERE id = ? AND persona_id = ? AND reviewed_at IS NULL`, [changedAt, input.proposalId, personaId])
      if (!proposal.changes) throw err.notFound('待审核提议不存在')
    }
    if (input.replaces) {
      const retired = await run(tx, `UPDATE im_shared_facts SET valid_to = ?
        WHERE id = ? AND persona_id = ? AND valid_to IS NULL`, [changedAt, input.replaces, personaId])
      if (!retired.changes) throw err.notFound('共享事实不存在')
    }
    if (input.content) {
      const active = await one<{ count: number }>(tx,
        'SELECT COUNT(*) FROM im_shared_facts WHERE persona_id = ? AND valid_to IS NULL', [personaId])
      if ((active?.count ?? 0) >= 10) throw err.validation('每个角色最多保留 10 条有效共享事实')
      await run(tx, 'INSERT INTO im_shared_facts (id, persona_id, content, created_at) VALUES (?, ?, ?, ?)',
        [ulid(), personaId, input.content, changedAt])
    }
  })
}
