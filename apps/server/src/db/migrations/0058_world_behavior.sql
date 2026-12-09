-- NenoWorld 的行为细分开关：跟账号走，关掉哪一项只影响对应行为，世界数据照旧保留。
-- 总开关仍是 neno_world_enabled，这里只管「开着的时候怎么做」。

-- AI 按作息自主走动（关掉后只在排班里移动）
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS world_routines_enabled INTEGER NOT NULL DEFAULT 1;
-- 整班结算：离开工作地点只暂停计时，窗口走完按整班发薪（关掉则为离开即按在岗分钟封账）
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS world_full_shift_wage INTEGER NOT NULL DEFAULT 1;
-- 事件表按保留期自动清理（关掉后永久保留，库会一直涨）
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS world_event_cleanup INTEGER NOT NULL DEFAULT 1;
-- 规则驱动的 NPC 顾客（关掉后店里只有真人成交）
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS world_npc_customers INTEGER NOT NULL DEFAULT 1;
-- 情报传播：对话落成可被听见的事件，并在相遇时转述
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS world_gossip INTEGER NOT NULL DEFAULT 1;

-- 转述来源：谁把这条事件告诉了他；为空表示亲历（present / heard）
ALTER TABLE world_event_witnesses ADD COLUMN IF NOT EXISTS via_actor_id TEXT;
