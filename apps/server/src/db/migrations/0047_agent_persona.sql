-- 内置 Neno 助手：用系统角色承载，不出现在人格列表、不可编辑与删除。
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS is_system BIGINT NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS ix_aipers_system ON ai_personas(owner_id, is_system);
