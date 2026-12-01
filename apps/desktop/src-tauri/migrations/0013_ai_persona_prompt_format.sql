-- 角色设定格式：与服务端 0044 对应；NULL 表示未设置，读取时按内容判断
ALTER TABLE ai_personas ADD COLUMN prompt_format TEXT;
