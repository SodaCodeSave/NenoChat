ALTER TABLE im_connections
  ADD COLUMN IF NOT EXISTS group_mode TEXT NOT NULL DEFAULT 'whitelist'
    CHECK (group_mode IN ('whitelist', 'blacklist'));

ALTER TABLE im_connections
  ADD COLUMN IF NOT EXISTS group_pairing_hash TEXT,
  ADD COLUMN IF NOT EXISTS group_pairing_expires_at BIGINT,
  ADD COLUMN IF NOT EXISTS group_pairing_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS group_pairing_issued_at BIGINT;
