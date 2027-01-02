-- 225_freelancer_admin_approvals
-- A Super Admin's own decision that one onboarding requirement is met for one freelancer.
-- Kept apart from the evidence: a training approval is not a StudyzHouse qualification, and an email approval is not
-- a verified address. StudyzHouse synchronization never reads or writes this table.
--
-- Additive only: no existing table or row changes. A revoked row stays as history.
-- Rollback is an ops step outside this file: deploy the previous code first, then drop this table and clear
-- schema_migrations row 225_freelancer_admin_approvals.

BEGIN;

CREATE TABLE IF NOT EXISTS freelancer_admin_approvals (
  id BIGSERIAL PRIMARY KEY,
  freelancer_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requirement VARCHAR(32) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'approved',
  reason TEXT NOT NULL,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_by_user_id BIGINT NOT NULL REFERENCES users(id),
  revoked_at TIMESTAMPTZ NULL,
  revoked_by_user_id BIGINT NULL REFERENCES users(id),
  revoke_reason TEXT NULL,
  CONSTRAINT freelancer_admin_approvals_requirement_chk CHECK (requirement IN ('training', 'email')),
  CONSTRAINT freelancer_admin_approvals_status_chk CHECK (
    (status = 'approved' AND revoked_at IS NULL)
    OR (status = 'revoked' AND revoked_at IS NOT NULL AND revoked_by_user_id IS NOT NULL AND revoke_reason IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS freelancer_admin_approvals_one_active_idx
  ON freelancer_admin_approvals (freelancer_user_id, requirement) WHERE status = 'approved';

INSERT INTO schema_migrations (version)
VALUES ('225_freelancer_admin_approvals')
ON CONFLICT (version) DO NOTHING;

COMMIT;
