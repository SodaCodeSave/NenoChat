-- 全局默认模型：主模型、识图模型、记忆模型与动态模型，都是 服务商 + 模型 的组合；
-- 任一为空表示未设置，走原有的角色级 → 服务商级解析链
ALTER TABLE ai_global_settings
  ADD COLUMN default_model_provider_id  TEXT,
  ADD COLUMN default_model              TEXT,
  ADD COLUMN vision_model_provider_id   TEXT,
  ADD COLUMN vision_model               TEXT,
  ADD COLUMN memory_model_provider_id   TEXT,
  ADD COLUMN memory_model               TEXT,
  ADD COLUMN moments_model_provider_id  TEXT,
  ADD COLUMN moments_model              TEXT;

-- 默认模型设置的展示模式：0 基础（主模型 + 识图模型），1 高级（额外显示记忆 + 动态）
ALTER TABLE ai_global_settings ADD COLUMN advanced_mode BIGINT NOT NULL DEFAULT 0;
