-- 对话模式：daily = 日常闲聊，roleplay = 场景扮演。
-- 会话上的这一列是唯一真相；角色上的一列只在新会话创建时决定初值，
-- 之后角色再改默认模式也不会回头改动已有会话。
-- 老数据一律 daily，行为与改造前完全一致。
ALTER TABLE ai_sessions ADD COLUMN IF NOT EXISTS chat_mode TEXT NOT NULL DEFAULT 'daily';
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS default_chat_mode TEXT NOT NULL DEFAULT 'daily';
