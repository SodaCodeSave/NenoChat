CREATE TABLE IF NOT EXISTS world_appointments (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  target_at BIGINT NOT NULL,
  tz TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'confirmed', 'cancelled')),
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS world_appointments_owner_world ON world_appointments(owner_id, world_id, target_at);
