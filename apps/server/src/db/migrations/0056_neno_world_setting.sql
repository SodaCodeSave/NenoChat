-- NenoWorld（Beta）总开关：关掉之后聊天不再注入世界状态、世界工具也不挂载。
-- 数据保留：关掉只是不让它参与聊天，重新打开还能接着用。
ALTER TABLE user_settings ADD COLUMN neno_world_enabled INTEGER NOT NULL DEFAULT 1;
