-- 角色扮演总开关：0 表示用户把这个客户端当纯 Agent/Chat 客户端用。
-- 只影响行为不改数据：已有会话、角色、记忆、世界全部原样保留，重新打开即恢复。
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS roleplay_enabled INTEGER NOT NULL DEFAULT 1;

-- 通用助手角色：不绑具体人设、不进通讯录，只作为关闭扮演后统一会话的容器。
-- 单独一列而不是复用 is_system，是因为 is_system 还绑着「不可编辑、禁分段、不沉淀记忆」那套助手专属约束。
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS is_assistant INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS ix_aipers_assistant ON ai_personas(owner_id, is_assistant, deleted_at);
