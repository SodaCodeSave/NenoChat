import { ulid } from '@nenochat/shared'
import { all, one, run, type Executor } from '../index'
import { now } from '../../util/clock'

export interface RssFeedRow {
  id: string
  owner_id: string
  persona_id: string
  name: string
  url: string
  enabled: number
  interval_minutes: number
  keywords: string | null
  etag: string | null
  last_modified: string | null
  next_due_at: number | null
  seeded_at: number | null
  last_poll_at: number | null
  last_poll_ok: number | null
  last_poll_message: string | null
  fail_count: number
  created_at: number
  updated_at: number
  deleted_at: number | null
}

export interface RssFeedListRow extends RssFeedRow {
  pending_count: number
}

export interface RssItemRow {
  id: string
  feed_id: string
  guid: string
  title: string
  url: string
  summary: string
  published_at: number | null
  fetched_at: number
  status: string
  used_at: number | null
}

/** 列表同时带出池中还有多少条待用素材，省得前端再查一次 */
export async function listFeeds(
  db: Executor,
  ownerId: string,
  freshSince: number,
): Promise<RssFeedListRow[]> {
  return all<RssFeedListRow>(
    db,
    `SELECT f.*,
            (SELECT COUNT(*) FROM rss_items i
              WHERE i.feed_id = f.id
                AND i.status = 'new'
                AND COALESCE(i.published_at, i.fetched_at) >= ?) AS pending_count
       FROM rss_feeds f
      WHERE f.owner_id = ? AND f.deleted_at IS NULL
      ORDER BY f.created_at`,
    [freshSince, ownerId],
  )
}

export async function findFeed(db: Executor, id: string): Promise<RssFeedRow | undefined> {
  return one<RssFeedRow>(db, 'SELECT * FROM rss_feeds WHERE id = ? AND deleted_at IS NULL', [id])
}

export async function countFeeds(db: Executor, ownerId: string): Promise<number> {
  const row = await one<{ c: number }>(
    db,
    'SELECT COUNT(*) AS c FROM rss_feeds WHERE owner_id = ? AND deleted_at IS NULL',
    [ownerId],
  )
  return row?.c ?? 0
}

export interface CreateFeedInput {
  ownerId: string
  personaId: string
  name: string
  url: string
  enabled: boolean
  intervalMinutes: number
  keywords: string | null
}

export async function createFeed(db: Executor, input: CreateFeedInput): Promise<RssFeedRow> {
  const ts = now()
  const row = await one<RssFeedRow>(
    db,
    `INSERT INTO rss_feeds
       (id, owner_id, persona_id, name, url, enabled, interval_minutes, keywords,
        etag, last_modified, next_due_at, seeded_at, last_poll_at, last_poll_ok,
        last_poll_message, fail_count, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL, NULL, NULL, 0, ?, ?, NULL)
     RETURNING *`,
    [
      ulid(),
      input.ownerId,
      input.personaId,
      input.name,
      input.url,
      input.enabled ? 1 : 0,
      input.intervalMinutes,
      input.keywords,
      // 新建后立刻到点，用户点完保存就能看到第一次拉取结果
      ts,
      ts,
      ts,
    ],
  )
  if (!row) throw new Error('创建订阅源后回读失败')
  return row
}

export interface UpdateFeedInput {
  name?: string
  url?: string
  personaId?: string
  enabled?: boolean
  intervalMinutes?: number
  keywords?: string | null
}

export async function updateFeed(
  db: Executor,
  id: string,
  patch: UpdateFeedInput,
): Promise<RssFeedRow> {
  const current = await findFeed(db, id)
  if (!current) throw new Error('订阅源不存在')

  const urlChanged = patch.url !== undefined && patch.url !== current.url
  const row = await one<RssFeedRow>(
    db,
    `UPDATE rss_feeds
        SET name = ?, url = ?, persona_id = ?, enabled = ?, interval_minutes = ?, keywords = ?,
            etag = ?, last_modified = ?, next_due_at = ?, seeded_at = ?, fail_count = ?,
            updated_at = ?
      WHERE id = ?
      RETURNING *`,
    [
      patch.name ?? current.name,
      patch.url ?? current.url,
      patch.personaId ?? current.persona_id,
      patch.enabled === undefined ? current.enabled : patch.enabled ? 1 : 0,
      patch.intervalMinutes ?? current.interval_minutes,
      patch.keywords === undefined ? current.keywords : patch.keywords,
      // 地址换了就作废条件请求缓存与首拉基线，否则会拿旧 ETag 去问新地址
      urlChanged ? null : current.etag,
      urlChanged ? null : current.last_modified,
      // 改地址或重新启用后立即到点，不用等到下个间隔
      urlChanged || patch.enabled === true ? now() : current.next_due_at,
      urlChanged ? null : current.seeded_at,
      urlChanged ? 0 : current.fail_count,
      now(),
      id,
    ],
  )
  if (!row) throw new Error('更新订阅源后回读失败')
  return row
}

export async function softDeleteFeed(db: Executor, id: string): Promise<void> {
  await run(db, 'UPDATE rss_feeds SET deleted_at = ?, updated_at = ? WHERE id = ?', [now(), now(), id])
}

/** 到点该拉的源；进程重启不会丢调度状态，全靠 next_due_at */
export async function listDueFeeds(db: Executor, at: number, limit: number): Promise<RssFeedRow[]> {
  return all<RssFeedRow>(
    db,
    `SELECT f.* FROM rss_feeds f
      WHERE f.enabled = 1 AND f.deleted_at IS NULL
        AND (f.next_due_at IS NULL OR f.next_due_at <= ?)
        -- 连接器关掉就整体停抓，用户对那个开关的预期就是「这东西停了」
        AND EXISTS (
          SELECT 1 FROM connectors c
           WHERE c.owner_id = f.owner_id AND c.type = 'rsshub'
             AND c.enabled = 1 AND c.deleted_at IS NULL
        )
      ORDER BY f.next_due_at NULLS FIRST
      LIMIT ?`,
    [at, limit],
  )
}

export interface SavePollResultInput {
  ok: boolean
  message: string
  etag?: string | null
  lastModified?: string | null
  nextDueAt: number
  /** 只有首拉成功时才写入 */
  seededAt?: number | null
  failCount: number
}

export async function savePollResult(
  db: Executor,
  id: string,
  input: SavePollResultInput,
): Promise<void> {
  await run(
    db,
    `UPDATE rss_feeds
        SET last_poll_at = ?, last_poll_ok = ?, last_poll_message = ?,
            etag = COALESCE(?, etag), last_modified = COALESCE(?, last_modified),
            next_due_at = ?, seeded_at = COALESCE(seeded_at, ?), fail_count = ?
      WHERE id = ?`,
    [
      now(),
      input.ok ? 1 : 0,
      input.message.slice(0, 200),
      input.etag ?? null,
      input.lastModified ?? null,
      input.nextDueAt,
      input.seededAt ?? null,
      input.failCount,
      id,
    ],
  )
}

export interface NewItemInput {
  guid: string
  title: string
  url: string
  summary: string
  publishedAt: number | null
  status: 'new' | 'baseline'
}

/** 批量入库；已存在的 guid 直接跳过，返回真正新增的条数 */
export async function insertItems(
  db: Executor,
  feedId: string,
  items: NewItemInput[],
): Promise<number> {
  if (items.length === 0) return 0
  const ts = now()
  let inserted = 0
  for (const item of items) {
    const result = await run(
      db,
      `INSERT INTO rss_items
         (id, feed_id, guid, title, url, summary, published_at, fetched_at, status, used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
       ON CONFLICT (feed_id, guid) DO NOTHING`,
      [
        ulid(),
        feedId,
        item.guid,
        item.title.slice(0, 300),
        item.url.slice(0, 2048),
        item.summary,
        item.publishedAt,
        ts,
        item.status,
      ],
    )
    inserted += result.changes
  }
  return inserted
}

/** 挑话题：只要该角色名下、仍在保鲜期内、没被用过的条目 */
export async function pickTopicItems(
  db: Executor,
  personaId: string,
  freshSince: number,
  limit: number,
): Promise<RssItemRow[]> {
  return all<RssItemRow>(
    db,
    `SELECT i.* FROM rss_items i
       JOIN rss_feeds f ON f.id = i.feed_id
      WHERE f.persona_id = ? AND f.enabled = 1 AND f.deleted_at IS NULL
        AND i.status = 'new'
        AND COALESCE(i.published_at, i.fetched_at) >= ?
        -- 连接器一关，素材供应跟着断，不会再拿去开口
        AND EXISTS (
          SELECT 1 FROM connectors c
           WHERE c.owner_id = f.owner_id AND c.type = 'rsshub'
             AND c.enabled = 1 AND c.deleted_at IS NULL
        )
      ORDER BY COALESCE(i.published_at, i.fetched_at) DESC
      LIMIT ?`,
    [personaId, freshSince, limit],
  )
}

export async function countPendingItems(
  db: Executor,
  feedId: string,
  freshSince: number,
): Promise<number> {
  const row = await one<{ c: number }>(
    db,
    `SELECT COUNT(*) AS c FROM rss_items
      WHERE feed_id = ? AND status = 'new'
        AND COALESCE(published_at, fetched_at) >= ?`,
    [feedId, freshSince],
  )
  return row?.c ?? 0
}

export async function markItemUsed(db: Executor, id: string): Promise<void> {
  await run(db, "UPDATE rss_items SET status = 'used', used_at = ? WHERE id = ? AND status = 'new'", [
    now(),
    id,
  ])
}

/** 过期清理：保鲜窗口外的待用条目不再参与挑选，太旧的直接删掉 */
export async function expireItems(
  db: Executor,
  freshSince: number,
  deleteBefore: number,
): Promise<void> {
  await run(
    db,
    `UPDATE rss_items SET status = 'expired'
      WHERE status = 'new' AND COALESCE(published_at, fetched_at) < ?`,
    [freshSince],
  )
  await run(db, 'DELETE FROM rss_items WHERE fetched_at < ?', [deleteBefore])
}
