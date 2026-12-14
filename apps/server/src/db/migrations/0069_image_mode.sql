-- 图像生成方式：tool = 工具调用（默认），keyword = 伪工具标记，供不支持工具调用的模型使用
ALTER TABLE ai_image_settings ADD COLUMN IF NOT EXISTS trigger_mode TEXT NOT NULL DEFAULT 'tool';

-- 伪工具模式的触发关键词，JSON 数组；留空表示每轮都注入生图说明块
ALTER TABLE ai_image_settings ADD COLUMN IF NOT EXISTS keywords TEXT NOT NULL DEFAULT '[]';

-- 关键词非空时仍强制每轮注入生图说明块
ALTER TABLE ai_image_settings ADD COLUMN IF NOT EXISTS keyword_always INTEGER NOT NULL DEFAULT 0;
