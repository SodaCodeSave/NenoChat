-- GalGame 模式：AI 每轮回复后生成输入框上方的快捷回复候选
ALTER TABLE ai_global_settings ADD COLUMN IF NOT EXISTS galgame_enabled INTEGER NOT NULL DEFAULT 0;
