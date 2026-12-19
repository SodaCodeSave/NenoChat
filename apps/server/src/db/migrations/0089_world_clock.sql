-- Existing worlds retain an unmodified real-time clock.
ALTER TABLE worlds ADD COLUMN clock_mode TEXT NOT NULL DEFAULT 'real' CHECK (clock_mode IN ('real', 'virtual'));
ALTER TABLE worlds ADD COLUMN clock_rate DOUBLE PRECISION NOT NULL DEFAULT 1 CHECK (clock_rate IN (0, 0.25, 0.5, 1, 2, 4, 8, 16));
ALTER TABLE worlds ADD COLUMN clock_anchor_real BIGINT;
ALTER TABLE worlds ADD COLUMN clock_anchor_virtual BIGINT;
ALTER TABLE worlds ADD COLUMN clock_mode_changed_at BIGINT;
ALTER TABLE worlds ADD COLUMN clock_anchor_elapsed BIGINT;
