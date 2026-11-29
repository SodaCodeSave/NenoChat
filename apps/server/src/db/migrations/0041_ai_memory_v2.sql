-- 记忆 v2：条目化（作用域/类型/重要度/时间有效性/访问统计/向量）+ 分层摘要

-- 摘要分层：rolling 覆盖近期对话，profile 是滚动重写的长期画像
ALTER TABLE ai_memory_summaries ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'rolling';
ALTER TABLE ai_memory_summaries ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT 'conversation';

-- 向量检索用的模型槽位；未配置时整条链路退回关键词打分
ALTER TABLE ai_global_settings ADD COLUMN IF NOT EXISTS embedding_model_provider_id TEXT;
ALTER TABLE ai_global_settings ADD COLUMN IF NOT EXISTS embedding_model TEXT;

CREATE TABLE IF NOT EXISTS ai_memory_items (
  id                     TEXT PRIMARY KEY,
  owner_id               TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- global / persona / conversation：决定这条记忆能被谁读到
  scope                  TEXT NOT NULL,
  scope_id               TEXT NOT NULL,
  -- 写入这条记忆的角色（全局记忆也记来源）
  persona_id             TEXT,
  -- profile / preference / event / plan / relation / world
  kind                   TEXT NOT NULL DEFAULT 'profile',
  -- 一句话、自包含，不依赖上下文就能读懂
  content                TEXT NOT NULL,
  importance             REAL NOT NULL DEFAULT 0.5,
  confidence             REAL NOT NULL DEFAULT 0.7,
  -- JSON 数组文本；NULL 表示还没向量化
  embedding              TEXT,
  embedding_model        TEXT,
  source_message_id      TEXT,
  source_conversation_id TEXT,
  valid_from             BIGINT NOT NULL,
  -- NULL 表示仍然有效；被新事实取代时写入失效时刻，保留可追溯的演变
  valid_to               BIGINT,
  last_used_at           BIGINT,
  use_count              BIGINT NOT NULL DEFAULT 0,
  -- active / rejected
  status                 TEXT NOT NULL DEFAULT 'active',
  superseded_by          TEXT,
  created_at             BIGINT NOT NULL,
  updated_at             BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_aimi_scope
  ON ai_memory_items(scope, scope_id, status, valid_to);
CREATE INDEX IF NOT EXISTS ix_aimi_owner
  ON ai_memory_items(owner_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_aimi_trgm
  ON ai_memory_items USING gin (content gin_trgm_ops);

-- 群聊等没有 ai_sessions 的流，用游标记录「整理到哪里了」
CREATE TABLE IF NOT EXISTS ai_memory_cursors (
  scope      TEXT NOT NULL,
  scope_id   TEXT NOT NULL,
  last_seq   BIGINT NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (scope, scope_id)
);

-- 旧扁平事实整体搬进 conversation 作用域：key/value 拼成一句自包含内容，
-- 被覆盖过的旧值按「已失效但保留」落库，rejected 的丢弃
INSERT INTO ai_memory_items
  (id, owner_id, scope, scope_id, persona_id, kind, content, importance, confidence,
   embedding, embedding_model, source_message_id, source_conversation_id,
   valid_from, valid_to, last_used_at, use_count, status, superseded_by, created_at, updated_at)
SELECT
  f.id,
  c.ai_owner_user_id,
  'conversation',
  f.conversation_id,
  c.ai_persona_id,
  CASE f.subject
    WHEN 'persona' THEN 'persona'
    WHEN 'relation' THEN 'relation'
    WHEN 'world' THEN 'world'
    ELSE 'profile'
  END,
  f.key || '：' || f.value,
  0.6,
  f.confidence,
  NULL,
  NULL,
  f.source_message_id,
  f.conversation_id,
  f.created_at,
  CASE WHEN f.status = 'active' THEN NULL ELSE f.updated_at END,
  NULL,
  0,
  'active',
  NULL,
  f.created_at,
  f.updated_at
FROM ai_memory_facts f
JOIN conversations c ON c.id = f.conversation_id
WHERE c.ai_owner_user_id IS NOT NULL
  AND f.status <> 'rejected'
  AND NOT EXISTS (SELECT 1 FROM ai_memory_items i WHERE i.id = f.id);
