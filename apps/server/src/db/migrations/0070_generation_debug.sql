-- 流式首次出字的打点，用于计算首字延迟；非流式留空
ALTER TABLE ai_generations ADD COLUMN IF NOT EXISTS first_token_at BIGINT;

-- 一轮回复里的工具调用记录：连接器/生图/MCP 统一记在这里，
-- args 保留截断后的参数摘要（生图即 prompt），供调试模式还原调用过程
CREATE TABLE IF NOT EXISTS ai_generation_tool_calls (
  id            TEXT PRIMARY KEY,
  generation_id TEXT NOT NULL,
  owner_id      TEXT NOT NULL,
  name          TEXT NOT NULL,
  args          TEXT,
  status        TEXT NOT NULL DEFAULT 'done',
  created_at    BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_aigtc_gen ON ai_generation_tool_calls(generation_id, created_at);
