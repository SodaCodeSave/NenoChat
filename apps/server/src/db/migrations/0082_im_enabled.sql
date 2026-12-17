-- An explicit administrator decision is required, including on staging databases.
INSERT INTO server_settings (key, value, updated_at)
VALUES ('im_enabled', 'false', 0)
ON CONFLICT (key) DO NOTHING;
