CREATE TABLE IF NOT EXISTS world_inventory_actions (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES world_actors(id) ON DELETE CASCADE,
  nonce TEXT NOT NULL,
  request TEXT NOT NULL,
  summary TEXT NOT NULL,
  PRIMARY KEY (world_id, actor_id, nonce)
);
