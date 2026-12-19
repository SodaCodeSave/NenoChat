-- A household is an explicit invitation; it does not move either actor.
CREATE TABLE IF NOT EXISTS world_households (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  home_location_id TEXT NOT NULL REFERENCES world_locations(id) ON DELETE CASCADE,
  player_actor_id TEXT NOT NULL REFERENCES world_actors(id) ON DELETE CASCADE,
  invited_actor_id TEXT NOT NULL REFERENCES world_actors(id) ON DELETE CASCADE,
  response TEXT NOT NULL DEFAULT 'pending' CHECK (response IN ('pending', 'accepted', 'declined')),
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS world_household_items (
  household_id TEXT NOT NULL REFERENCES world_households(id) ON DELETE CASCADE,
  item_key TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  storage TEXT NOT NULL CHECK (storage IN ('decoration', 'locker')),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (household_id, item_key, storage)
);
