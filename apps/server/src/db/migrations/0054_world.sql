-- Neno City（World）：聊天优先世界模拟的持久层。
-- 世界时间不落库，由服务端 UTC 时间戳与 worlds.tz 推导；这里只存客观事实
-- （位置、钱包、库存、商品、事件），模型不得自行编造这些值。

CREATE TABLE IF NOT EXISTS worlds (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  template_id TEXT NOT NULL,
  -- IANA 时区，如 Asia/Shanghai；换算走 Intl，不依赖 tzdata
  tz          TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  currency    TEXT NOT NULL DEFAULT '金币',
  created_at  BIGINT NOT NULL,
  updated_at  BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_worlds_owner ON worlds(owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS world_locations (
  id          TEXT PRIMARY KEY,
  world_id    TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  -- 模板内的稳定键（cafe / store / street / home），用于幂等建房
  loc_key     TEXT NOT NULL,
  name        TEXT NOT NULL,
  -- business / public / home
  kind        TEXT NOT NULL DEFAULT 'public',
  description TEXT NOT NULL DEFAULT '',
  -- 地图方框（相对 0-1000 的画布坐标）
  x INTEGER NOT NULL DEFAULT 0,
  y INTEGER NOT NULL DEFAULT 0,
  w INTEGER NOT NULL DEFAULT 200,
  h INTEGER NOT NULL DEFAULT 140,
  UNIQUE (world_id, loc_key)
);

CREATE TABLE IF NOT EXISTS world_businesses (
  id             TEXT PRIMARY KEY,
  world_id       TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  location_id    TEXT NOT NULL REFERENCES world_locations(id) ON DELETE CASCADE,
  biz_key        TEXT NOT NULL,
  name           TEXT NOT NULL,
  -- cafe / convenience
  kind           TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  -- 营业区间，按 World 时区的当天分钟数；close < open 表示跨夜
  open_minute    INTEGER NOT NULL DEFAULT 480,
  close_minute   INTEGER NOT NULL DEFAULT 1320,
  owner_actor_id TEXT,
  UNIQUE (world_id, biz_key)
);

CREATE TABLE IF NOT EXISTS world_products (
  id          TEXT PRIMARY KEY,
  world_id    TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  business_id TEXT NOT NULL REFERENCES world_businesses(id) ON DELETE CASCADE,
  prod_key    TEXT NOT NULL,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'drink',
  price       INTEGER NOT NULL,
  -- NULL 表示不限量
  stock       INTEGER,
  on_sale     INTEGER NOT NULL DEFAULT 1,
  UNIQUE (business_id, prod_key)
);

CREATE TABLE IF NOT EXISTS world_actors (
  id              TEXT PRIMARY KEY,
  world_id        TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  owner_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- user / ai / npc
  kind            TEXT NOT NULL,
  name            TEXT NOT NULL,
  user_id         TEXT REFERENCES users(id) ON DELETE CASCADE,
  persona_id      TEXT REFERENCES ai_personas(id) ON DELETE CASCADE,
  location_id     TEXT REFERENCES world_locations(id) ON DELETE SET NULL,
  activity        TEXT NOT NULL DEFAULT '',
  -- idle / working / shopping / walking
  activity_kind   TEXT NOT NULL DEFAULT 'idle',
  job_business_id TEXT,
  job_title       TEXT NOT NULL DEFAULT '',
  created_at      BIGINT NOT NULL,
  updated_at      BIGINT NOT NULL
);
-- 一个 World 里一个账号只有一个用户 Actor
CREATE UNIQUE INDEX IF NOT EXISTS ux_wa_user
  ON world_actors(world_id, user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_wa_world_loc ON world_actors(world_id, location_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_wa_persona
  ON world_actors(world_id, persona_id) WHERE persona_id IS NOT NULL;

-- NPC 人设与运行态分开：运行态（位置/钱包）在 world_actors，人设在这里
CREATE TABLE IF NOT EXISTS world_npcs (
  actor_id     TEXT PRIMARY KEY REFERENCES world_actors(id) ON DELETE CASCADE,
  world_id     TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  title        TEXT NOT NULL DEFAULT '',
  speech_style TEXT NOT NULL DEFAULT '',
  bio          TEXT NOT NULL DEFAULT '',
  business_id  TEXT
);

CREATE TABLE IF NOT EXISTS world_wallets (
  actor_id     TEXT PRIMARY KEY REFERENCES world_actors(id) ON DELETE CASCADE,
  world_id     TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  balance      INTEGER NOT NULL DEFAULT 0,
  total_income BIGINT NOT NULL DEFAULT 0,
  total_expense BIGINT NOT NULL DEFAULT 0,
  updated_at   BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS world_transactions (
  id              TEXT PRIMARY KEY,
  world_id        TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  actor_id        TEXT NOT NULL REFERENCES world_actors(id) ON DELETE CASCADE,
  -- purchase / wage / adjust
  kind            TEXT NOT NULL,
  -- 有符号：支出为负
  amount          INTEGER NOT NULL,
  balance_after   INTEGER NOT NULL,
  business_id     TEXT,
  product_id      TEXT,
  quantity        INTEGER NOT NULL DEFAULT 1,
  memo            TEXT NOT NULL DEFAULT '',
  -- 唯一约束是幂等的唯一保障：同一笔请求重放只能产生一条记录
  idempotency_key TEXT NOT NULL,
  created_at      BIGINT NOT NULL,
  UNIQUE (idempotency_key)
);
CREATE INDEX IF NOT EXISTS ix_wt_actor ON world_transactions(actor_id, created_at DESC);

CREATE TABLE IF NOT EXISTS world_inventory (
  actor_id   TEXT NOT NULL REFERENCES world_actors(id) ON DELETE CASCADE,
  item_key   TEXT NOT NULL,
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'drink',
  quantity   INTEGER NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (actor_id, item_key)
);

CREATE TABLE IF NOT EXISTS world_events (
  id          TEXT PRIMARY KEY,
  world_id    TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  -- purchase / work_start / work_end / move / shift
  kind        TEXT NOT NULL,
  actor_id    TEXT,
  location_id TEXT,
  business_id TEXT,
  -- 一句话客观描述，直接进上下文
  summary     TEXT NOT NULL,
  payload     TEXT,
  created_at  BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_we_world ON world_events(world_id, created_at DESC);

-- 感知范围：谁听见/看见了这个事件。没有记录的人（远处 NPC）就不知道。
CREATE TABLE IF NOT EXISTS world_event_witnesses (
  event_id TEXT NOT NULL REFERENCES world_events(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES world_actors(id) ON DELETE CASCADE,
  -- present / heard / told
  channel  TEXT NOT NULL DEFAULT 'present',
  PRIMARY KEY (event_id, actor_id)
);
CREATE INDEX IF NOT EXISTS ix_wew_actor ON world_event_witnesses(actor_id, event_id);

-- 会话接入 World：两列都为空表示不接，行为与改造前逐字一致
ALTER TABLE ai_sessions ADD COLUMN IF NOT EXISTS world_id TEXT;
ALTER TABLE ai_sessions ADD COLUMN IF NOT EXISTS actor_id TEXT;
CREATE INDEX IF NOT EXISTS ix_ais_world ON ai_sessions(world_id) WHERE world_id IS NOT NULL;
