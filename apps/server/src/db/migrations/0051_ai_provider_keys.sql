-- 服务商多 API Key：每个 Key 可以绑定若干模型，空绑定表示兜底全部模型
CREATE TABLE IF NOT EXISTS ai_provider_keys (
  id           TEXT PRIMARY KEY,
  provider_id  TEXT NOT NULL,
  owner_id     TEXT NOT NULL,
  label        TEXT NOT NULL DEFAULT '',
  api_key_enc  TEXT NOT NULL,
  models_json  TEXT,
  priority     INTEGER NOT NULL DEFAULT 0,
  enabled      INTEGER NOT NULL DEFAULT 1,
  last_used_at BIGINT,
  created_at   BIGINT NOT NULL,
  updated_at   BIGINT NOT NULL,
  deleted_at   BIGINT
);

CREATE INDEX IF NOT EXISTS idx_ai_provider_keys_provider ON ai_provider_keys (provider_id, deleted_at);

-- 旧版单密钥搬成兜底 Key，之后请求一律从 Key 表取密钥
INSERT INTO ai_provider_keys
  (id, provider_id, owner_id, label, api_key_enc, models_json, priority, enabled, created_at, updated_at)
SELECT 'key_' || p.id, p.id, p.owner_id, '默认密钥', p.api_key_enc, NULL, 0, 1, p.created_at, p.updated_at
FROM ai_providers p
WHERE p.api_key_enc IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM ai_provider_keys k WHERE k.provider_id = p.id);

UPDATE ai_providers SET api_key_enc = NULL WHERE api_key_enc IS NOT NULL;
