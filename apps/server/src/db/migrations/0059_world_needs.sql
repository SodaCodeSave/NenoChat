-- 需求：饿与困。0 见底、100 满。
-- 世界时间是 1:1 现实时间，所以这里只存「上次结算时的值 + 时刻」，
-- 当前值一律按时间戳线性推导——关掉客户端的时候人一样会饿。

CREATE TABLE IF NOT EXISTS world_needs (
  actor_id   TEXT NOT NULL REFERENCES world_actors(id) ON DELETE CASCADE,
  -- hunger / energy
  need_key   TEXT NOT NULL,
  value      REAL NOT NULL DEFAULT 80,
  settled_at BIGINT NOT NULL,
  PRIMARY KEY (actor_id, need_key)
);
