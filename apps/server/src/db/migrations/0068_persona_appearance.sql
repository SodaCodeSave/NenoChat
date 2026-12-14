-- 角色外貌：只供生图工具按需注入，不参与日常聊天提示词
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS appearance TEXT NOT NULL DEFAULT '';

-- 图像生成：外貌功能的全局开关与模型未指定参数时的默认策略
ALTER TABLE ai_image_settings ADD COLUMN IF NOT EXISTS appearance_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_image_settings ADD COLUMN IF NOT EXISTS appearance_default TEXT NOT NULL DEFAULT 'exclude';
