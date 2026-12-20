CREATE TABLE IF NOT EXISTS world_relationship_agreements (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES world_actors(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('ritual', 'preference')),
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 120),
  response TEXT NOT NULL DEFAULT 'pending' CHECK (response IN ('pending', 'accepted', 'declined', 'revoked')),
  created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS world_agreements_scope_idx ON world_relationship_agreements (owner_id, world_id, actor_id, response);
