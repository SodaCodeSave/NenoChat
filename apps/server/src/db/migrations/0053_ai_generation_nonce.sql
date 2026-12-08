-- 生成幂等键：客户端退到后台、断线重发或浏览器重试时，
-- 同一个 client_nonce 只允许跑一轮生成，否则同一句话会拿到两份回复。
ALTER TABLE ai_generations ADD COLUMN IF NOT EXISTS client_nonce TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS ux_aig_conv_nonce
  ON ai_generations(conversation_id, client_nonce) WHERE client_nonce IS NOT NULL;
