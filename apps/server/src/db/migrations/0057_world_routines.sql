-- AI 的自主生活：家在哪儿、一天各自去哪。
-- 位置与活动只由服务端按时间推导，模型不得编造；排班永远压过作息。

-- 家：AI 接入世界时的落脚点；没有它，新角色会一直「不在任何地点」
ALTER TABLE world_actors ADD COLUMN IF NOT EXISTS home_location_id TEXT
  REFERENCES world_locations(id) ON DELETE SET NULL;

-- 日常作息：某个人在某个时段的常规去处。窗口一律当天内（start < end），
-- 跨夜拆成两段，避免把跨夜判断再引进来一次。
CREATE TABLE IF NOT EXISTS world_routines (
  id            TEXT PRIMARY KEY,
  world_id      TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  actor_id      TEXT NOT NULL REFERENCES world_actors(id) ON DELETE CASCADE,
  location_id   TEXT NOT NULL REFERENCES world_locations(id) ON DELETE CASCADE,
  weekdays      TEXT NOT NULL,
  start_minute  INTEGER NOT NULL,
  end_minute    INTEGER NOT NULL,
  activity      TEXT NOT NULL DEFAULT '',
  activity_kind TEXT NOT NULL DEFAULT 'idle',
  -- 时段重叠时数值大的先生效，再按窗口长度
  priority      INTEGER NOT NULL DEFAULT 0,
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_wr_actor ON world_routines(actor_id, active);
CREATE INDEX IF NOT EXISTS ix_wr_world ON world_routines(world_id, active);
-- 一个人同一时段只能有一条作息：重复生成靠它兜住，不会把同一个人排出两份日程
CREATE UNIQUE INDEX IF NOT EXISTS ux_wr_slot ON world_routines(actor_id, start_minute) WHERE active = 1;

-- 累计在岗：离开工作地点只暂停计时，不把当天剩下的工时作废
ALTER TABLE world_shift_sessions ADD COLUMN IF NOT EXISTS accrued_minutes INTEGER NOT NULL DEFAULT 0;
