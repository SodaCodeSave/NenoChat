-- 角色参考图：生图时作为图生图的输入图，与外貌设定同一开关控制
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS reference_image_url TEXT NOT NULL DEFAULT '';
