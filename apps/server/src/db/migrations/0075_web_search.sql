-- 网络搜索设置：从连接器里独立出来，每个用户一份，只启用一家服务商
CREATE TABLE IF NOT EXISTS web_search_settings (
  owner_id          TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- deepseek | tavily | searxng
  provider          TEXT NOT NULL DEFAULT 'deepseek',
  enabled           BIGINT NOT NULL DEFAULT 1,
  -- 非敏感配置 JSON：mode / baseUrl / count / keywords / keywordAlways
  config            TEXT NOT NULL DEFAULT '{}',
  -- 加密后的密钥 JSON，如 { "apiKey": "..." }
  secret_enc        TEXT,
  last_test_at      BIGINT,
  last_test_ok      BIGINT,
  last_test_message TEXT,
  created_at        BIGINT NOT NULL,
  updated_at        BIGINT NOT NULL
);

-- 把旧的 DeepSeek 搜索连接器搬过来：config 与密文原样保留，只去掉连接器专属字段
INSERT INTO web_search_settings
  (owner_id, provider, enabled, config, secret_enc, last_test_at, last_test_ok,
   last_test_message, created_at, updated_at)
SELECT
  c.owner_id,
  'deepseek',
  c.enabled,
  jsonb_build_object(
    'mode', COALESCE(c.config::jsonb->>'mode', 'tool'),
    'baseUrl', c.config::jsonb->>'baseUrl',
    'count', COALESCE((c.config::jsonb->>'count')::int, 5),
    'keywords', COALESCE(c.config::jsonb->'keywords', '[]'::jsonb),
    'keywordAlways', COALESCE((c.config::jsonb->>'keywordAlways')::text::boolean, false)
  )::text,
  c.secret_enc,
  c.last_test_at,
  c.last_test_ok,
  c.last_test_message,
  c.created_at,
  c.updated_at
FROM connectors c
WHERE c.type = 'deepseek_search'
  AND c.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM web_search_settings w WHERE w.owner_id = c.owner_id);

-- 老连接器记录软删除，避免残留的 deepseek_search 类型在设置页报错
UPDATE connectors
SET deleted_at = updated_at, updated_at = updated_at
WHERE type = 'deepseek_search' AND deleted_at IS NULL;
