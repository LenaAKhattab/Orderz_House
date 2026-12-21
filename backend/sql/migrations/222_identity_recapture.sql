-- 222_identity_recapture
-- Administrative identity recapture / reverification.
--
-- * freelancer_identity_recapture_requests: one audited row per staff recapture request
--   (requested sides, reason, notes, previous effective verification). At most one OPEN
--   request per freelancer (partial unique index) — no duplicates, no bulk revocation.
-- * freelancer_account_activation_requests gains:
--     invalidated_at / invalidated_by_user_id / invalidation_recapture_id
--       → a historical approval stays status='approved' (history preserved) but no longer
--         satisfies CURRENT verification once invalidated by a recapture request.
--     recapture_request_id
--       → the new submission that answers a recapture request (new review revision).
--     front_reused_from_request_id / back_reused_from_request_id
--       → selective side replacement: the preserved side references the earlier stored
--         object server-side; historical files are never overwritten.
--
-- Additive only (new nullable columns + new table). Older app versions keep working: the
-- freelancer API keeps reporting the legacy statuses (see freelancerIdentityGate).
-- Rollback is an ops step outside this file: drop the table/columns and clear
-- schema_migrations row 222_identity_recapture.

BEGIN;

CREATE TABLE IF NOT EXISTS freelancer_identity_recapture_requests (
  id BIGSERIAL PRIMARY KEY,
  freelancer_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_request_id BIGINT NULL REFERENCES freelancer_account_activation_requests(id) ON DELETE SET NULL,
  requested_sides VARCHAR(8) NOT NULL,
  reason_code VARCHAR(32) NOT NULL,
  notes TEXT NULL,
  requested_by_user_id BIGINT NOT NULL REFERENCES users(id),
  requested_by_role VARCHAR(32) NULL,
  previous_effective_status VARCHAR(32) NULL,
  previous_effective_source VARCHAR(32) NULL,
  manual_verification_revoked BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(16) NOT NULL DEFAULT 'open',
  submitted_request_id BIGINT NULL REFERENCES freelancer_account_activation_requests(id) ON DELETE SET NULL,
  completed_request_id BIGINT NULL REFERENCES freelancer_account_activation_requests(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ NULL,
  CONSTRAINT freelancer_identity_recapture_sides_chk CHECK (requested_sides IN ('front', 'back', 'both')),
  CONSTRAINT freelancer_identity_recapture_status_chk CHECK (status IN ('open', 'completed', 'cancelled')),
  CONSTRAINT freelancer_identity_recapture_reason_chk CHECK (
    reason_code IN ('blurry', 'cropped', 'glare', 'incorrect_document', 'approved_by_mistake', 'expired', 'other')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS freelancer_identity_recapture_one_open_idx
  ON freelancer_identity_recapture_requests (freelancer_user_id)
  WHERE status = 'open';

CREATE INDEX IF NOT EXISTS freelancer_identity_recapture_source_idx
  ON freelancer_identity_recapture_requests (source_request_id);

ALTER TABLE freelancer_account_activation_requests
  ADD COLUMN IF NOT EXISTS invalidated_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS invalidated_by_user_id BIGINT NULL REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS invalidation_recapture_id BIGINT NULL,
  ADD COLUMN IF NOT EXISTS recapture_request_id BIGINT NULL,
  ADD COLUMN IF NOT EXISTS front_reused_from_request_id BIGINT NULL,
  ADD COLUMN IF NOT EXISTS back_reused_from_request_id BIGINT NULL;

CREATE INDEX IF NOT EXISTS freelancer_activation_requests_invalidated_idx
  ON freelancer_account_activation_requests (invalidated_at)
  WHERE invalidated_at IS NOT NULL;

INSERT INTO schema_migrations (version)
VALUES ('222_identity_recapture')
ON CONFLICT (version) DO NOTHING;

COMMIT;
