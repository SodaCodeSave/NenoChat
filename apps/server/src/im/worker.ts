import { type Message } from '@nenochat/shared'
import type { FastifyInstance } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { all, one, run, type DB } from '../db'
import { withTx } from '../db/tx'
import * as ai from '../db/repo/ai'
import * as messages from '../db/repo/messages'
import { compactMemoryAfterGeneration, enqueueGeneration } from '../services/ai-service'
import { writeChange } from '../services/change-log'
import { emitMessageCreated, emitMessageUpdated } from '../ws/emitter'
import { insertMessage, source } from './mirror'
import { generateReply, GenerationFailure } from './generation'
import { privateMemoryFloor } from './private-facts'
import { imGate } from './gate'
import { connection, ownerSession, policy, type Connection, type ImEvent } from './store'
import { NapCatTransport, QqTransport } from './transports'
import { QqGatewayTransport, type QqSocketFactory } from './qq-gateway'
import { WeixinTransport } from './weixin'

type FinalStatus = 'sent' | 'failed' | 'unknown' | 'expired'

async function permitted(db: DB, event: ImEvent): Promise<Connection | null> {
  if (!(await imGate(db)).enabled) return null
  const row = await connection(db, event.connection_id)
  if (!row?.enabled || row.revision !== event.connection_revision) return null
  if (!(await one(db, "SELECT id FROM users WHERE id = ? AND status = 'active'", [row.owner_id]))) return null
  if (event.kind === 'group' && !row.groups.includes(event.target_id)) return null
  if (event.scope === 'proactive') {
    if (row.bound_id !== event.sender_id) return null
    if (!event.conversation_id || (row.owner_selected_conversation_id ?? row.conversation_id) !== event.conversation_id) return null
  } else if (event.scope === 'owner') {
    if (row.bound_id !== event.sender_id) return null
    if (event.conversation_id && (await ownerSession(db, row.owner_id, event.conversation_id))?.persona_id !== event.persona_id) return null
  } else if (event.scope !== 'control' && event.persona_id) {
    const current = await policy(db, event.persona_id)
    if ((current?.revision ?? 0) !== event.policy_revision) return null
    const persona = await ai.findPersona(db, event.persona_id)
    if (persona?.owner_id !== row.owner_id) return null
    if (event.scope === 'isolated'
        && await privateMemoryFloor(db, { ...event, persona_id: event.persona_id }) >= event.received_at) return null
  } else if (event.scope === 'control' && event.policy_revision && event.persona_id) {
    if ((await policy(db, event.persona_id))?.revision !== event.policy_revision) return null
  }
  return row
}

async function finish(db: DB, event: ImEvent, status: FinalStatus, reason: string | null, deliveryId: string | null = null) {
  const changes = await withTx(db, async (tx) => {
    const row = await connection(tx, event.connection_id)
    if (!row) return null
    const updated = await one<ImEvent>(tx, `
      UPDATE im_events SET status = ?, reason = ?, delivery_id = ?,
        input = CASE WHEN scope = 'owner' THEN NULL ELSE input END,
        reply = CASE WHEN scope IN ('control', 'owner', 'proactive') THEN NULL ELSE reply END
      WHERE id = ? AND status IN ('pending','generating','ready','sending') RETURNING *`,
    [status, reason, deliveryId, event.id])
    if (!updated) return null
    const inbound = updated.message_id ? await messages.findById(tx, updated.message_id) : undefined
    let created: Message | undefined
    let modified: Message | undefined
    if (inbound) {
      const meta = messages.mapMessage(inbound).meta
      const current = { ...meta, im: { ...source(row, updated, 'inbound', status), reason, deliveryId } }
      const changed = await one<messages.MessageRow>(tx, `
        UPDATE messages SET meta = ?, updated_at = ? WHERE id = ? RETURNING *`,
      [JSON.stringify(current), Date.now(), inbound.id])
      if (changed) {
        modified = messages.mapMessage(changed)
        await writeChange(tx, { entity: 'message', entityId: inbound.id, op: 'upsert',
          conversationId: inbound.conversation_id, payload: modified, actorId: row.owner_id })
      }
    }
    if (status === 'sent' && event.scope === 'owner' && updated.conversation_id && event.reply) {
      created = await insertMessage(tx, row, { ...updated, reply: event.reply }, updated.conversation_id, 'outbound')
    }
    return { created, modified }
  })
  if (changes?.modified) await emitMessageUpdated(db, changes.modified).catch(() => undefined)
  if (changes?.created) await emitMessageCreated(db, changes.created, null).catch(() => undefined)
}

export function registerImWorker(app: FastifyInstance, db: Pool, qqFetch: typeof fetch, qqSocket?: QqSocketFactory,
  weixinFetch: typeof fetch = fetch) {
  const napcat = new NapCatTransport(db)
  const qq = new QqTransport(qqFetch)
  const gateway = new QqGatewayTransport(db, qq, qqSocket)
  const weixin = new WeixinTransport(db, weixinFetch)
  const lockKey = 183238467
  let leader: PoolClient | null = null
  let detachLeaderError: (() => void) | null = null
  let busy: Promise<void> | null = null
  let refresh: Promise<void> | null = null
  let running: Promise<void> | null = null
  let stopping = false
  let timer: ReturnType<typeof setInterval> | undefined
  let nextRefreshAt = 0
  let gate: Awaited<ReturnType<typeof imGate>> | null = null
  let activeTurn: AbortController | null = null

  function pause() {
    activeTurn?.abort()
    napcat.close()
    gateway.close()
    weixin.close()
  }

  async function refreshGate() {
    const current = await imGate(db)
    if (stopping) return
    if (!current.enabled || gate?.revision !== current.revision) pause()
    gate = current
    if (!current.enabled || !leader || running) return
    const rows = await all<Connection>(db, `
      SELECT c.* FROM im_connections c JOIN users u ON u.id = c.owner_id
      WHERE c.enabled AND u.status = 'active' AND (c.adapter = 'onebot11' OR c.adapter = 'weixin' OR c.qq_mode = 'websocket')`)
    if (leader && !stopping) {
      napcat.refresh(rows.filter((row) => row.adapter === 'onebot11'), current.revision)
      gateway.refresh(rows.filter((row) => row.qq_mode === 'websocket'), current.revision)
      weixin.refresh(rows.filter((row) => row.adapter === 'weixin'), current.revision)
    }
  }

  async function work(event: ImEvent, signal: AbortSignal) {
    const row = await permitted(db, event)
    if (!row) return finish(db, event, 'failed', 'settings_changed')
    if (row.silent && event.scope !== 'control') return finish(db, event, 'failed', 'silent')
    if (event.status === 'pending') {
      if (event.scope === 'owner' && event.message_id) {
        const inbound = await messages.findVisibleById(db, event.message_id, row.owner_id)
        if (!inbound || inbound.deleted_at) return finish(db, event, 'failed', 'input_unavailable')
        event.input = inbound.content
      }
      if (Date.now() >= event.expires_at) return finish(db, event, 'expired', 'reply_window_expired')
      if (!leader || stopping) return
      if (!(await run(db, "UPDATE im_events SET status = 'generating' WHERE id = ? AND status = 'pending'", [event.id])).changes) return
      try {
        const task = async () => {
          if (signal.aborted || !leader || stopping || !(await permitted(db, event))) throw new GenerationFailure('settings_changed')
          return generateReply(db, row, event, signal, async () => Boolean(leader && await permitted(db, event)) && !stopping)
        }
        const reply = event.scope === 'owner' && event.conversation_id
          ? await enqueueGeneration(event.conversation_id, task) : await task()
        if (!(await permitted(db, event))) return finish(db, event, 'failed', 'settings_changed')
        await run(db, "UPDATE im_events SET status = 'ready', reply = ? WHERE id = ? AND status = 'generating'",
          [reply, event.id])
      } catch (error) {
        const reason = error instanceof GenerationFailure ? error.reason : 'model_failed'
        await finish(db, event, reason === 'reply_window_expired' ? 'expired' : 'failed', reason)
      }
      return
    }
    if (Date.now() >= event.expires_at) return finish(db, event, 'expired', 'reply_window_expired')
    if (!event.reply || !leader || stopping) return
    if (!(await run(db, "UPDATE im_events SET status = 'sending' WHERE id = ? AND status = 'ready'", [event.id])).changes) return
    if (!(await permitted(db, event))) return finish(db, event, 'failed', 'settings_changed')
    if (signal.aborted || !leader || stopping) return finish(db, event, 'failed', 'settings_changed')
    const result = row.adapter === 'onebot11' ? await napcat.send(row, event)
      : row.adapter === 'weixin'
        ? await weixin.send(row, event, async () => Boolean(leader && await permitted(db, event)) && !stopping, signal)
        : await qq.send(row, event, async () => Boolean(leader && await permitted(db, event)) && !stopping, signal)
    if (result.status === 'retry') {
      await run(db, "UPDATE im_events SET status = 'ready', reason = ?, retry_at = ? WHERE id = ? AND status = 'sending'",
        [result.reason, Date.now() + 1000, event.id])
      return
    }
    if (result.status === 'sent') {
      await finish(db, event, 'sent', null, result.id)
      if (event.scope === 'owner' && event.conversation_id && event.persona_id) {
        const persona = await ai.findPersona(db, event.persona_id)
        const session = await ai.findSession(db, event.conversation_id)
        const provider = session?.provider_id ? await ai.findProvider(db, session.provider_id) : undefined
        const user = await one<{ display_name: string }>(db, 'SELECT display_name FROM users WHERE id = ?', [row.owner_id])
        if (persona && provider?.key_location === 'server' && provider.owner_id === row.owner_id && await permitted(db, event)) {
          await compactMemoryAfterGeneration(db, { conversationId: event.conversation_id,
            userId: row.owner_id, persona, provider, userName: user?.display_name ?? '用户', signal })
        }
      }
    } else {
      await finish(db, event, result.status, result.reason)
    }
  }

  async function watchdog() {
    const interrupted = await all<ImEvent>(db, "SELECT * FROM im_events WHERE status IN ('generating', 'sending')")
    for (const event of interrupted) {
      const sending = event.status === 'sending'
      await finish(db, event, sending ? 'unknown' : 'failed', sending ? 'delivery_interrupted' : 'generation_interrupted')
    }
  }

  async function takeLeadership() {
    const client = await db.connect()
    let released = false
    const onError = () => {
      if (leader === client) leader = null
      detachLeaderError = null
      pause()
      released = true
      client.release(true)
    }
    client.once('error', onError)
    try {
      const lock = await one<{ locked: boolean }>(client, 'SELECT pg_try_advisory_lock(?) AS locked', [lockKey])
      if (released) return
      if (!lock?.locked || stopping) {
        if (lock?.locked) await run(client, 'SELECT pg_advisory_unlock(?)', [lockKey])
        client.removeListener('error', onError)
        if (!released) client.release()
        return
      }
      leader = client
      detachLeaderError = () => client.removeListener('error', onError)
      await watchdog()
    } catch (error) {
      if (leader === client) leader = null
      detachLeaderError = null
      client.removeListener('error', onError)
      if (!released) client.release(true)
      throw error
    }
  }

  function tick() {
    if (stopping) return
    if (!refresh && Date.now() >= nextRefreshAt) {
      nextRefreshAt = Date.now() + 500
      refresh = refreshGate().catch(() => {
        gate = null
        pause()
        app.log.warn('IM bridge could not refresh its runtime settings')
      }).finally(() => { refresh = null })
    }
    if (!gate?.enabled) return
    if (!leader) {
      if (!running && !busy && !refresh) {
        running = takeLeadership().catch(() => {
          app.log.warn('IM bridge could not acquire worker lock')
        }).finally(() => { running = null })
      }
      return
    }
    if (running) return
    if (!busy) {
      busy = one<ImEvent>(db, `SELECT * FROM im_events WHERE status IN ('pending','ready') AND retry_at <= ?
        ORDER BY received_at, id LIMIT 1`, [Date.now()])
        .then((event) => {
          if (!event || !leader || stopping || !gate?.enabled) return
          activeTurn = new AbortController()
          return work(event, activeTurn.signal)
        })
        .catch(() => {
          // Recover in-flight markers before processing anything else. Provider payloads stay out of logs.
          app.log.warn('IM bridge could not process a queued event')
          return watchdog().catch(() => undefined)
        }).finally(() => { activeTurn = null; busy = null })
    }
  }

  app.addHook('onReady', async () => {
    timer = setInterval(tick, 150)
    timer.unref()
    tick()
  })
  app.addHook('onClose', async () => {
    stopping = true
    clearInterval(timer)
    pause()
    await Promise.allSettled([busy, running, refresh])
    const client = leader
    if (client) {
      try {
        await run(client, 'SELECT pg_advisory_unlock(?)', [lockKey])
      } catch {
        // Throw away the session so the next worker can acquire the advisory lock.
        if (leader === client) {
          leader = null
          detachLeaderError?.()
          detachLeaderError = null
          client.release(true)
        }
        return
      }
      if (leader === client) {
        leader = null
        detachLeaderError?.()
        detachLeaderError = null
        client.release()
      }
    }
  })
}
