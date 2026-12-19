ALTER TABLE world_appointments ADD COLUMN IF NOT EXISTS invited_actor_id TEXT REFERENCES world_actors(id) ON DELETE SET NULL;
ALTER TABLE world_appointments ADD COLUMN IF NOT EXISTS response TEXT CHECK (response IN ('pending', 'accepted', 'declined'));
