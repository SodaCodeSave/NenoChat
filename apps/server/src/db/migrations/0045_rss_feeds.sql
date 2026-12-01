-- RSS 订阅源：内容是给 AI 主动消息做话题素材的，不会出现在聊天界面里
CREATE TABLE IF NOT EXISTS rss_feeds (
  id                TEXT PRIMARY KEY,
  owner_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- 素材归属角色：该源只喂给这一个角色
  persona_id        TEXT NOT NULL REFERENCES ai_personas(id) ON DELETE CASCADE,
  name              TEXT NOT NULL,
  -- 完整 feed 地址，或以 / 开头的 RSSHub 路由
  url               TEXT NOT NULL,
  enabled           BIGINT NOT NULL DEFAULT 1,
  interval_minutes  BIGINT NOT NULL DEFAULT 30,
  -- 逗号分隔的关键词，命中任一才入库为候选；空表示不过滤
  keywords          TEXT,
  -- 条件请求凭据，命中 304 时不解析正文
  etag              TEXT,
  last_modified     TEXT,
  next_due_at       BIGINT,
  -- 首次拉取时间：此之前的条目只当基线入库，不参与话题挑选
  seeded_at         BIGINT,
  last_poll_at      BIGINT,
  last_poll_ok      BIGINT,
  last_poll_message TEXT,
  fail_count        BIGINT NOT NULL DEFAULT 0,
  created_at        BIGINT NOT NULL,
  updated_at        BIGINT NOT NULL,
  deleted_at        BIGINT
);

CREATE INDEX IF NOT EXISTS ix_rss_feeds_due
  ON rss_feeds(enabled, next_due_at);
CREATE INDEX IF NOT EXISTS ix_rss_feeds_persona
  ON rss_feeds(owner_id, persona_id, deleted_at);

-- 条目池：只用于挑选话题与去重，从不直接展示
CREATE TABLE IF NOT EXISTS rss_items (
  id           TEXT PRIMARY KEY,
  feed_id      TEXT NOT NULL REFERENCES rss_feeds(id) ON DELETE CASCADE,
  -- 去重键：guid → link → 标题与时间的哈希
  guid         TEXT NOT NULL,
  title        TEXT NOT NULL DEFAULT '',
  url          TEXT NOT NULL DEFAULT '',
  summary      TEXT NOT NULL DEFAULT '',
  published_at BIGINT,
  fetched_at   BIGINT NOT NULL,
  -- new 待用 / baseline 首拉基线 / used 已用作话题 / expired 超出保鲜窗口
  status       TEXT NOT NULL DEFAULT 'new',
  used_at      BIGINT,
  UNIQUE (feed_id, guid)
);

CREATE INDEX IF NOT EXISTS ix_rss_items_pool
  ON rss_items(feed_id, status, published_at);
CREATE INDEX IF NOT EXISTS ix_rss_items_fetched
  ON rss_items(fetched_at);
