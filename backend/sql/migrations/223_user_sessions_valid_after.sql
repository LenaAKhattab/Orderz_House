-- 223_user_sessions_valid_after
-- Session cutoff per user: access tokens issued before this moment are rejected. Set when a forgotten
-- password is reset, so a stolen or old token stops working. NULL = no cutoff (previous behaviour).
--
-- Additive only; the application tolerates the column being absent. Rollback is an ops step outside
-- this file: remove the column and clear schema_migrations row 223_user_sessions_valid_after.

BEGIN;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS sessions_valid_after TIMESTAMPTZ NULL;

INSERT INTO schema_migrations (version)
VALUES ('223_user_sessions_valid_after')
ON CONFLICT (version) DO NOTHING;

COMMIT;
