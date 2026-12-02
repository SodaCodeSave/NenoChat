-- 上下文窗口设置：历史条数与各块 token 预算，存 JSON。
-- 空串表示用户没改过，读取时按默认档位补齐；只有用户动过的字段才落库。
ALTER TABLE ai_global_settings ADD COLUMN IF NOT EXISTS context_limits TEXT NOT NULL DEFAULT '';
