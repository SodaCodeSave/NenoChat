-- 重生成不删旧回复：把它标成「被替换的分支」，
-- 聊天记录与提示词按 replaced_at IS NULL 过滤，分支切换时在两条之间挪这个时间戳。
ALTER TABLE messages ADD COLUMN IF NOT EXISTS branch_key TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS replaced_at BIGINT;

-- 同一槽位的候选回复按 branch_key 聚合，非空才建索引
CREATE INDEX IF NOT EXISTS ix_msg_branch ON messages(branch_key)
  WHERE branch_key IS NOT NULL;
