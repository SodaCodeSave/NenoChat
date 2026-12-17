ALTER TABLE im_connections DROP CONSTRAINT IF EXISTS im_connections_adapter_check;
ALTER TABLE im_connections ADD CONSTRAINT im_connections_adapter_check
  CHECK (adapter IN ('onebot11', 'qq', 'weixin'));

ALTER TABLE im_connections DROP CONSTRAINT IF EXISTS im_qq_mode;
ALTER TABLE im_connections ADD CONSTRAINT im_qq_mode CHECK (
  (adapter = 'qq' AND qq_mode IS NOT NULL AND qq_mode IN ('websocket', 'webhook'))
  OR (adapter IN ('onebot11', 'weixin') AND qq_mode IS NULL)
);

ALTER TABLE im_events DROP CONSTRAINT IF EXISTS im_events_scope_check;
ALTER TABLE im_events ADD CONSTRAINT im_events_scope_check
  CHECK (scope IN ('owner', 'isolated', 'shared', 'control', 'proactive'));

CREATE TABLE im_weixin_sessions (
  connection_id TEXT PRIMARY KEY REFERENCES im_connections(id) ON DELETE CASCADE,
  gate_revision BIGINT NOT NULL,
  connection_revision INTEGER NOT NULL,
  sync_buf TEXT NOT NULL DEFAULT ''
);

CREATE TABLE im_weixin_contexts (
  connection_id TEXT NOT NULL REFERENCES im_connections(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  context_token TEXT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (connection_id, user_id)
);

CREATE TABLE im_weixin_scans (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  gate_revision BIGINT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('starting', 'waiting', 'scaned', 'need_verifycode', 'authorized', 'expired', 'cancelled', 'failed')),
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  qrcode TEXT,
  url TEXT,
  qr_png TEXT,
  connection_id TEXT REFERENCES im_connections(id) ON DELETE SET NULL
);
CREATE INDEX ix_im_weixin_scan_owner ON im_weixin_scans(owner_id, created_at);
