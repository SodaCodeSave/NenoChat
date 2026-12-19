-- 启动落点：page:<导航键> 表示进入一级页面，ai:<会话id> 表示直接进入该 AI 私聊。
-- NULL 表示沿用旧行为：回到上次停留的会话。
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS startup_target TEXT;
