-- 挂牌只记录游戏条件，不触发扣款或租金结算。
ALTER TABLE world_locations ADD COLUMN IF NOT EXISTS property_mode TEXT;
ALTER TABLE world_locations ADD COLUMN IF NOT EXISTS property_amount INTEGER;
ALTER TABLE world_locations ADD COLUMN IF NOT EXISTS property_period TEXT;
