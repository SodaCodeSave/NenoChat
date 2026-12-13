-- 清空 AI 记忆时给摘要也写失效时刻，不物理删除历史
ALTER TABLE ai_memory_summaries ADD COLUMN IF NOT EXISTS valid_to BIGINT;
CREATE INDEX IF NOT EXISTS ix_aims_valid ON ai_memory_summaries(conversation_id, valid_to);
