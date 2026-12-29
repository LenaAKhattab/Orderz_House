-- 224_studyzhouse_training_foundation
-- Local records for StudyzHouse training under shared contract V1-U1: stable subjects, two-sided links,
-- activation grants, signed operations, qualification snapshots, inbound events, nonces and training cohorts.
--
-- Nothing here is read by an eligibility gate unless STUDYZHOUSE_ENFORCEMENT_ENABLED is on.
-- Additive only: no existing table or row changes. No personal data, codes, tokens or submissions are stored.
-- Rollback is an ops step outside this file: drop these nine tables and clear schema_migrations row
-- 224_studyzhouse_training_foundation.

BEGIN;

-- One random identifier per freelancer, the same across every link.
CREATE TABLE IF NOT EXISTS studyzhouse_subjects (
  freelancer_user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  orderz_subject_id UUID NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- A student belongs to the first subject confirmed on both sides, and stays so after an unlink.
CREATE TABLE IF NOT EXISTS studyzhouse_student_owners (
  student_id VARCHAR(128) PRIMARY KEY,
  orderz_subject_id UUID NOT NULL REFERENCES studyzhouse_subjects(orderz_subject_id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS studyzhouse_account_links (
  link_id UUID PRIMARY KEY,
  freelancer_user_id BIGINT NOT NULL REFERENCES studyzhouse_subjects(freelancer_user_id) ON DELETE RESTRICT,
  orderz_subject_id UUID NOT NULL REFERENCES studyzhouse_subjects(orderz_subject_id) ON DELETE RESTRICT,
  course_id VARCHAR(128) NOT NULL,
  policy_version BIGINT NOT NULL,
  -- ENDING is local: blocked here, waiting for StudyzHouse to acknowledge.
  status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  consented_at TIMESTAMPTZ NOT NULL,
  consent_version VARCHAR(32) NOT NULL,
  candidate_id UUID NULL,
  candidate_student_id VARCHAR(128) NULL,
  candidate_expires_at TIMESTAMPTZ NULL,
  student_id VARCHAR(128) NULL,
  enrollment_id VARCHAR(128) NULL,
  confirmation_operation_id UUID NULL,
  confirmed_at TIMESTAMPTZ NULL,
  continue_url TEXT NULL,
  -- First time the qualification opened work while recently verified. Cleared by a revocation.
  work_accepted_at TIMESTAMPTZ NULL,
  end_origin VARCHAR(16) NULL,
  end_reason_code VARCHAR(32) NULL,
  end_note TEXT NULL,
  ended_by_user_id BIGINT NULL REFERENCES users(id),
  ended_at TIMESTAMPTZ NULL,
  -- Last authenticated contact about this link. Separate from the snapshot's own timestamp.
  last_verified_at TIMESTAMPTZ NULL,
  last_sync_error_code VARCHAR(64) NULL,
  next_sync_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT studyzhouse_links_policy_chk CHECK (policy_version >= 1),
  CONSTRAINT studyzhouse_links_status_chk CHECK (
    status IN ('PENDING', 'AWAITING_OH_CONFIRMATION', 'ACTIVE', 'ENDING', 'ENDED')
  ),
  CONSTRAINT studyzhouse_links_active_chk CHECK (
    status <> 'ACTIVE'
    OR (student_id IS NOT NULL AND enrollment_id IS NOT NULL
        AND confirmation_operation_id IS NOT NULL AND confirmed_at IS NOT NULL)
  ),
  CONSTRAINT studyzhouse_links_candidate_chk CHECK (
    (status = 'AWAITING_OH_CONFIRMATION')
    = (candidate_id IS NOT NULL AND candidate_student_id IS NOT NULL AND candidate_expires_at IS NOT NULL)
  ),
  CONSTRAINT studyzhouse_links_end_chk CHECK (
    status NOT IN ('ENDING', 'ENDED') OR (end_origin IN ('ORDERZHOUSE', 'STUDYZHOUSE') AND ended_at IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS studyzhouse_links_one_open_per_freelancer_idx
  ON studyzhouse_account_links (freelancer_user_id) WHERE status <> 'ENDED';
CREATE UNIQUE INDEX IF NOT EXISTS studyzhouse_links_one_active_per_student_idx
  ON studyzhouse_account_links (student_id) WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS studyzhouse_links_due_idx
  ON studyzhouse_account_links (next_sync_at) WHERE next_sync_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS studyzhouse_activation_grants (
  grant_id UUID PRIMARY KEY,
  link_id UUID NOT NULL REFERENCES studyzhouse_account_links(link_id) ON DELETE RESTRICT,
  entitlement_basis VARCHAR(48) NOT NULL,
  entitlement_reference VARCHAR(64) NULL,
  -- SENDING is local: StudyzHouse has not answered yet. FAILED is local: it refused.
  status VARCHAR(32) NOT NULL DEFAULT 'SENDING',
  issued_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  last_error_code VARCHAR(64) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT studyzhouse_grants_window_chk CHECK (
    expires_at > issued_at AND expires_at <= issued_at + INTERVAL '72 hours'
  ),
  CONSTRAINT studyzhouse_grants_status_chk CHECK (
    status IN ('SENDING', 'FAILED', 'ISSUED', 'AWAITING_CONFIRMATION', 'CONSUMED', 'EXPIRED', 'SUPERSEDED', 'REVOKED')
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS studyzhouse_grants_one_open_idx
  ON studyzhouse_activation_grants (link_id) WHERE status IN ('SENDING', 'ISSUED', 'AWAITING_CONFIRMATION');

-- Signed commands. The confirmation code is never stored, only a keyed digest of the request.
CREATE TABLE IF NOT EXISTS studyzhouse_link_operations (
  operation_id UUID PRIMARY KEY,
  link_id UUID NOT NULL REFERENCES studyzhouse_account_links(link_id) ON DELETE RESTRICT,
  kind VARCHAR(16) NOT NULL,
  grant_id UUID NULL REFERENCES studyzhouse_activation_grants(grant_id) ON DELETE RESTRICT,
  candidate_id UUID NULL,
  student_id VARCHAR(128) NULL,
  body_digest CHAR(64) NULL,
  reason_code VARCHAR(32) NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Set after 20 failed attempts. The operation keeps retrying hourly and needs an operator.
  dead_lettered_at TIMESTAMPTZ NULL,
  last_error_code VARCHAR(64) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT studyzhouse_operations_kind_chk CHECK (
    (kind = 'CONFIRM' AND grant_id IS NOT NULL AND candidate_id IS NOT NULL AND student_id IS NOT NULL AND body_digest IS NOT NULL)
    OR (kind = 'REVOKE' AND reason_code IS NOT NULL)
  ),
  CONSTRAINT studyzhouse_operations_status_chk CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED'))
);
CREATE UNIQUE INDEX IF NOT EXISTS studyzhouse_operations_one_revoke_idx
  ON studyzhouse_link_operations (link_id) WHERE kind = 'REVOKE';
CREATE INDEX IF NOT EXISTS studyzhouse_operations_link_idx ON studyzhouse_link_operations (link_id);
CREATE INDEX IF NOT EXISTS studyzhouse_operations_due_idx
  ON studyzhouse_link_operations (next_attempt_at) WHERE status = 'PENDING' AND kind = 'REVOKE';

-- Newest accepted state per link. A link has exactly one course and policy version.
CREATE TABLE IF NOT EXISTS studyzhouse_qualification_snapshots (
  link_id UUID PRIMARY KEY REFERENCES studyzhouse_account_links(link_id) ON DELETE RESTRICT,
  event_id UUID NOT NULL,
  revision BIGINT NOT NULL,
  content_hash CHAR(64) NOT NULL,
  enrollment_id VARCHAR(128) NULL,
  enrollment_status VARCHAR(16) NOT NULL,
  required_lessons INTEGER NOT NULL,
  completed_required_lessons INTEGER NOT NULL,
  required_tasks INTEGER NOT NULL,
  passed_required_tasks INTEGER NOT NULL,
  final_assessment_status VARCHAR(32) NOT NULL,
  qualification_status VARCHAR(32) NOT NULL,
  evidence_type VARCHAR(32) NOT NULL,
  qualified_at TIMESTAMPTZ NULL,
  source_updated_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT studyzhouse_snapshots_revision_chk CHECK (revision >= 1),
  CONSTRAINT studyzhouse_snapshots_qualified_chk CHECK (
    qualification_status <> 'QUALIFIED'
    OR (evidence_type = 'REAL_AUTOMATIC' AND final_assessment_status = 'PASSED' AND qualified_at IS NOT NULL
        AND enrollment_status IN ('ACTIVE', 'COMPLETED')
        AND required_lessons > 0 AND completed_required_lessons = required_lessons
        AND required_tasks > 0 AND passed_required_tasks = required_tasks)
  )
);

-- Inbox: every authenticated state judged against a known link, including refused ones. No raw payload.
CREATE TABLE IF NOT EXISTS studyzhouse_qualification_events (
  event_id UUID PRIMARY KEY,
  payload_hash CHAR(64) NOT NULL,
  link_id UUID NOT NULL REFERENCES studyzhouse_account_links(link_id) ON DELETE RESTRICT,
  revision BIGINT NOT NULL,
  source VARCHAR(16) NOT NULL,
  outcome VARCHAR(16) NOT NULL,
  reason_code VARCHAR(64) NULL,
  attempts INTEGER NOT NULL DEFAULT 1,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT studyzhouse_events_outcome_chk CHECK (outcome IN ('APPLIED', 'STALE', 'REJECTED')),
  CONSTRAINT studyzhouse_events_source_chk CHECK (source IN ('EVENT', 'RECONCILE'))
);
CREATE INDEX IF NOT EXISTS studyzhouse_events_link_idx ON studyzhouse_qualification_events (link_id, revision);

CREATE TABLE IF NOT EXISTS studyzhouse_request_nonces (
  key_id VARCHAR(128) NOT NULL,
  nonce VARCHAR(64) NOT NULL,
  seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (key_id, nonce)
);
CREATE INDEX IF NOT EXISTS studyzhouse_nonces_seen_idx ON studyzhouse_request_nonces (seen_at);

-- Training-only protection for named people. Rows start as 'proposed' and have no effect until approved;
-- revoking restores the previous state. Never grants identity, approval, payment, membership or a pass.
CREATE TABLE IF NOT EXISTS freelancer_training_cohorts (
  id BIGSERIAL PRIMARY KEY,
  batch_id UUID NOT NULL,
  freelancer_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cohort_code VARCHAR(48) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'proposed',
  basis JSONB NOT NULL DEFAULT '{}'::jsonb,
  proposed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_at TIMESTAMPTZ NULL,
  approved_by_user_id BIGINT NULL REFERENCES users(id),
  approval_reference TEXT NULL,
  revoked_at TIMESTAMPTZ NULL,
  revoked_by_user_id BIGINT NULL REFERENCES users(id),
  revoke_reason TEXT NULL,
  CONSTRAINT freelancer_training_cohorts_status_chk CHECK (status IN ('proposed', 'approved', 'revoked')),
  CONSTRAINT freelancer_training_cohorts_code_chk CHECK (
    cohort_code IN ('grandfathered_eligible', 'paid_pending_start')
  ),
  CONSTRAINT freelancer_training_cohorts_approval_chk CHECK (
    status <> 'approved'
    OR (approved_at IS NOT NULL AND approved_by_user_id IS NOT NULL AND approval_reference IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS freelancer_training_cohorts_one_open_idx
  ON freelancer_training_cohorts (freelancer_user_id) WHERE status <> 'revoked';
CREATE INDEX IF NOT EXISTS freelancer_training_cohorts_batch_idx
  ON freelancer_training_cohorts (batch_id);

INSERT INTO schema_migrations (version)
VALUES ('224_studyzhouse_training_foundation')
ON CONFLICT (version) DO NOTHING;

COMMIT;
