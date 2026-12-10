-- AI 的需求模拟（饿 / 困）开关。关掉后世界只跑位置与班次，不再有人自己找饭吃。
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS world_needs_enabled INTEGER NOT NULL DEFAULT 1;
