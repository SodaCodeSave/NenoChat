-- 图像生成设置：单套全局，可挂到现有服务商或自定义 OpenAI 兼容端点
CREATE TABLE IF NOT EXISTS ai_image_settings (
  user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  provider_id  TEXT,
  base_url     TEXT NOT NULL DEFAULT '',
  api_key_enc  TEXT,
  model        TEXT NOT NULL DEFAULT 'gpt-image-1',
  size         TEXT NOT NULL DEFAULT '1024x1024',
  quality      TEXT NOT NULL DEFAULT 'medium',
  enabled      INTEGER NOT NULL DEFAULT 1,
  last_test_ok INTEGER,
  last_test_at BIGINT,
  last_test_message TEXT,
  updated_at   BIGINT NOT NULL
);
