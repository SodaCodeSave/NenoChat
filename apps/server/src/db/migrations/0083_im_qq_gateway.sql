ALTER TABLE im_connections ADD COLUMN qq_mode TEXT;
UPDATE im_connections SET qq_mode = 'webhook' WHERE adapter = 'qq';
ALTER TABLE im_connections ADD CONSTRAINT im_qq_mode CHECK (
  (adapter = 'qq' AND qq_mode IS NOT NULL AND qq_mode IN ('websocket', 'webhook'))
  OR (adapter = 'onebot11' AND qq_mode IS NULL)
);

CREATE TABLE im_qq_gateway_sessions (
  connection_id TEXT PRIMARY KEY REFERENCES im_connections(id) ON DELETE CASCADE,
  gate_revision BIGINT NOT NULL,
  connection_revision INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  last_seq BIGINT NOT NULL
);

CREATE TABLE im_qq_scans (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  gate_revision BIGINT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('starting', 'waiting', 'authorized', 'expired', 'cancelled', 'failed')),
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  url TEXT,
  qr_png TEXT,
  connection_id TEXT REFERENCES im_connections(id) ON DELETE SET NULL
);
CREATE INDEX ix_im_qq_scan_owner ON im_qq_scans(owner_id, created_at);
