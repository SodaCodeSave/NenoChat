CREATE TABLE IF NOT EXISTS world_gift_notes (
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  sender_actor_id TEXT NOT NULL REFERENCES world_actors(id) ON DELETE CASCADE,
  recipient_actor_id TEXT NOT NULL REFERENCES world_actors(id) ON DELETE CASCADE,
  nonce TEXT NOT NULL,
  item_name TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  note TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, sender_actor_id, nonce)
);
CREATE INDEX IF NOT EXISTS ix_world_gift_notes_recipient ON world_gift_notes(world_id, recipient_actor_id, created_at DESC);
