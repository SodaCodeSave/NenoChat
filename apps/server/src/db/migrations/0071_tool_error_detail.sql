-- 工具调用返回的原始错误/结果摘要，失败时保留完整错误信息供调试模式展示
ALTER TABLE ai_generation_tool_calls ADD COLUMN IF NOT EXISTS detail TEXT;
