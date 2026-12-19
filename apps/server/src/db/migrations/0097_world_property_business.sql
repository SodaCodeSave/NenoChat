CREATE TABLE IF NOT EXISTS world_property_claims (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  location_id TEXT NOT NULL UNIQUE REFERENCES world_locations(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES world_actors(id) ON DELETE CASCADE,
  mode TEXT NOT NULL,
  amount INTEGER NOT NULL,
  period TEXT,
  proposal TEXT,
  business_id TEXT REFERENCES world_businesses(id) ON DELETE SET NULL,
  created_at BIGINT NOT NULL
);
