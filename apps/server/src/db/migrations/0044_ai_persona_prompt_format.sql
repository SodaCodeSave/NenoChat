-- 角色设定的格式：structured = 简介/性格/场景三段结构化设定；legacy = 旧版角色卡自由文本。
-- 留 NULL 表示「未设置」：读取时按内容自动判断（有结构化设定就用结构化，否则用角色卡），
-- 所以老数据一条都不用回填，也不会被改写。两份内容都在时，这个字段决定谁参与注入，
-- 另一份只保留数据、不注入，切回原格式随时能拿回来。
ALTER TABLE ai_personas ADD COLUMN IF NOT EXISTS prompt_format TEXT;
