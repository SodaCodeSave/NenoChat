-- 角色设定与提示词分层：与服务端 0043 对应，本地镜像同样只新增列，不改旧列
ALTER TABLE ai_personas ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_personas ADD COLUMN personality TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_personas ADD COLUMN scenario TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_personas ADD COLUMN creator_notes TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_personas ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
ALTER TABLE ai_personas ADD COLUMN system_prompt_mode TEXT NOT NULL DEFAULT 'append';
ALTER TABLE ai_personas ADD COLUMN speech_style TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_personas ADD COLUMN behavior_rules TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_personas ADD COLUMN example_messages TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_personas ADD COLUMN post_history_instructions TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_personas ADD COLUMN alternate_greetings TEXT NOT NULL DEFAULT '[]';
ALTER TABLE ai_personas ADD COLUMN card_spec TEXT;
ALTER TABLE ai_personas ADD COLUMN card_raw TEXT;
