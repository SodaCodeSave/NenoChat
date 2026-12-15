-- 通用助手与内置助手标记：与服务端 0062 对应；本地镜像靠它区分「角色」与「助手」，
-- 断网或冷启动时也能把通用助手的会话和角色会话分开。
ALTER TABLE ai_personas ADD COLUMN is_system INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_personas ADD COLUMN is_assistant INTEGER NOT NULL DEFAULT 0;
