ALTER TABLE world_actors ADD COLUMN IF NOT EXISTS housing_tenure TEXT;
ALTER TABLE world_actors ADD COLUMN IF NOT EXISTS housing_rent INTEGER;
ALTER TABLE world_actors ADD COLUMN IF NOT EXISTS housing_rent_period TEXT;
ALTER TABLE world_actors ADD COLUMN IF NOT EXISTS housing_configured INTEGER NOT NULL DEFAULT 0;
