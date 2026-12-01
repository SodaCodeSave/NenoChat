-- 角色设定与提示词分层：补齐 SillyTavern V2 的提示词相关字段 + NenoChat 扩展字段。
-- 全部带默认值、旧行不写回：读写路径对空值的行为与改造前一致，迁移是渐进式的。
-- 旧的 system_prompt 保持原义（不拆分、不改写），card 继续作为旧版自由文本设定。

-- 角色设定：定义「是谁 / 什么样 / 在什么情境里」，与行为指令分开存
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS personality TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS scenario TEXT NOT NULL DEFAULT '';

-- 创作者备注与标签：元数据，不注入模型
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS creator_notes TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS tags TEXT NOT NULL DEFAULT '[]';

-- 角色提示词与全局提示词的关系：append = 追加（NenoChat 原生，旧角色默认）
-- replace = 替换全局提示词（SillyTavern V2 语义）
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS system_prompt_mode TEXT NOT NULL DEFAULT 'append';

-- NenoChat 原生扩展字段：不映射回 SillyTavern 的任何字段
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS speech_style TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS behavior_rules TEXT NOT NULL DEFAULT '';

-- 示例对话（mes_example）与历史后指令（post_history_instructions）
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS example_messages TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS post_history_instructions TEXT NOT NULL DEFAULT '';

-- 备用开场白：greeting 是 first_mes，这里存 alternate_greetings
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS alternate_greetings TEXT NOT NULL DEFAULT '[]';

-- 导入来源与原始卡 JSON：导出时用 card_raw 还原未建模字段（creator / extensions 等）
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS card_spec TEXT;
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS card_raw TEXT;
