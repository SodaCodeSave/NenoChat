-- 语音生成与识别设置：独立于连接器，一套配置同时提供 TTS 与 ASR
CREATE TABLE IF NOT EXISTS voice_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'mimo',
  enabled INTEGER NOT NULL DEFAULT 0,
  mode TEXT NOT NULL DEFAULT 'tool',
  base_url TEXT NOT NULL DEFAULT '',
  app_id TEXT,
  cluster TEXT,
  asr_cluster TEXT,
  tts_model TEXT,
  tts_voice TEXT,
  tts_instruction TEXT,
  asr_model TEXT,
  secret_enc TEXT,
  voice_probability REAL NOT NULL DEFAULT 0,
  voice_tool INTEGER NOT NULL DEFAULT 0,
  asr_enabled INTEGER NOT NULL DEFAULT 1,
  asr_language TEXT NOT NULL DEFAULT 'auto',
  last_test_ok INTEGER,
  last_test_at BIGINT,
  last_test_message TEXT,
  updated_at BIGINT NOT NULL
);
