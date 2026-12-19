ALTER TABLE world_households ADD COLUMN IF NOT EXISTS previous_home_location_id TEXT;
ALTER TABLE world_households ADD COLUMN IF NOT EXISTS previous_housing_tenure TEXT;
ALTER TABLE world_households DROP CONSTRAINT IF EXISTS world_households_response_check;
ALTER TABLE world_households ADD CONSTRAINT world_households_response_check CHECK (response IN ('pending', 'accepted', 'declined', 'withdrawn', 'ended'));
