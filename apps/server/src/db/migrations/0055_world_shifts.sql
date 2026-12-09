-- 第二刀：排班、当班会话与工资结算。
-- 作息唯一来源是 world_shifts：AI 现编的日程不能作为工资依据。

CREATE TABLE IF NOT EXISTS world_jobs (
  id           TEXT PRIMARY KEY,
  world_id     TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  business_id  TEXT NOT NULL REFERENCES world_businesses(id) ON DELETE CASCADE,
  job_key      TEXT NOT NULL,
  title        TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  -- 时薪；工资按在岗分钟折算
  hourly_wage  INTEGER NOT NULL,
  -- '1,2,3,4,5'，0=周日
  weekdays     TEXT NOT NULL,
  start_minute INTEGER NOT NULL,
  end_minute   INTEGER NOT NULL,
  openings     INTEGER NOT NULL DEFAULT 1,
  active       INTEGER NOT NULL DEFAULT 1,
  created_at   BIGINT NOT NULL,
  UNIQUE (world_id, business_id, job_key)
);

CREATE TABLE IF NOT EXISTS world_shifts (
  id           TEXT PRIMARY KEY,
  world_id     TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  actor_id     TEXT NOT NULL REFERENCES world_actors(id) ON DELETE CASCADE,
  business_id  TEXT NOT NULL REFERENCES world_businesses(id) ON DELETE CASCADE,
  job_id       TEXT,
  job_title    TEXT NOT NULL DEFAULT '',
  weekdays     TEXT NOT NULL,
  start_minute INTEGER NOT NULL,
  end_minute   INTEGER NOT NULL,
  hourly_wage  INTEGER NOT NULL,
  active       INTEGER NOT NULL DEFAULT 1,
  created_at   BIGINT NOT NULL
);
-- 同一个人在同一天同一时段只排一个班，避免重复结算
CREATE UNIQUE INDEX IF NOT EXISTS ux_shift_slot
  ON world_shifts(actor_id, business_id, weekdays, start_minute) WHERE active = 1;
CREATE INDEX IF NOT EXISTS ix_shift_actor ON world_shifts(actor_id, active);

-- 一次当班：进入工作地点开始计时，离开或班次结束封账
CREATE TABLE IF NOT EXISTS world_shift_sessions (
  id              TEXT PRIMARY KEY,
  world_id        TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  shift_id        TEXT NOT NULL REFERENCES world_shifts(id) ON DELETE CASCADE,
  actor_id        TEXT NOT NULL REFERENCES world_actors(id) ON DELETE CASCADE,
  business_id     TEXT NOT NULL REFERENCES world_businesses(id) ON DELETE CASCADE,
  day_key         TEXT NOT NULL,
  started_at      BIGINT NOT NULL,
  ended_at        BIGINT,
  minutes         INTEGER,
  wage            INTEGER,
  -- open / closed：closed 表示账已经能结，settled 由工资流水表达
  status          TEXT NOT NULL DEFAULT 'open',
  created_at      BIGINT NOT NULL,
  updated_at      BIGINT NOT NULL,
  -- 同一个班次同一天只有一条会话；工资结算幂等就靠它
  UNIQUE (shift_id, day_key)
);
CREATE INDEX IF NOT EXISTS ix_wss_open ON world_shift_sessions(world_id, status);
