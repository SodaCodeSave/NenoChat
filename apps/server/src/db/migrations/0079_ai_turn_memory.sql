-- NULL 表示没有记录；空数组表示本轮未注入 AI 记忆条目。
ALTER TABLE ai_generations ADD COLUMN IF NOT EXISTS memory_item_ids JSONB;

-- ai_generation_id 也接受旧客户端提供的值，只有服务端生成的消息可以写入此关联。
ALTER TABLE messages ADD COLUMN IF NOT EXISTS memory_generation_id TEXT
  REFERENCES ai_generations(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS ix_messages_memory_generation
  ON messages(memory_generation_id) WHERE memory_generation_id IS NOT NULL;
