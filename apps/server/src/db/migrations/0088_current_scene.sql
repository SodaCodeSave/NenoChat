-- 仅普通扮演会话使用，不改变角色卡、关系或消息。
ALTER TABLE ai_sessions ADD COLUMN IF NOT EXISTS current_scene TEXT;
