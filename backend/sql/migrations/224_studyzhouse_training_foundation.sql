-- 224_studyzhouse_training_foundation
-- Local records for StudyzHouse training: account links, activation grants (outbox), qualification
-- snapshots, the inbound event inbox, and reversible training cohorts.
--
-- Nothing here is read by an eligibility gate unless STUDYZHOUSE_ENFORCEMENT_ENABLED is on.
-- Additive only: no existing table or row changes. No personal data, documents or submissions are stored.
-- Rollback is an ops step outside this file: drop these five tables and clear schema_migrations row
-- 224_studyzhouse_training_foundation.

BEGIN;

CREATE TABLE IF NOT EXISTS studyzhouse_account_links (
  link_id UUID PRIMARY KEY,
  freelancer_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  orderz_subject_id UUID NOT NULL,
  student_id VARCHAR(128) NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  consented_at TIMESTAMPTZ NOT NULL,
  consent_version VARCHAR(32) NOT NULL,
  confirmed_at TIMESTAMPTZ NULL,
  revoked_at TIMESTAMPTZ NULL,
  revoked_by_user_id BIGINT NULL REFERENCES users(id),
  revoke_reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT studyzhouse_links_status_chk CHECK (status IN ('pending', 'active', 'revoked')),
  CONSTRAINT studyzhouse_links_active_chk CHECK (
    status <> 'active' OR (student_id IS NOT NULL AND confirmed_at IS NOT NULL)
  )
);

-- One open link per freelancer, and one freelancer per student.
CREATE UNIQUE INDEX IF NOT EXISTS studyzhouse_links_one_open_per_freelancer_idx
  ON studyzhouse_account_links (freelancer_user_id) WHERE status <> 'revoked';
CREATE UNIQUE INDEX IF NOT EXISTS studyzhouse_links_one_active_per_student_idx
  ON studyzhouse_account_links (student_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS studyzhouse_activation_grants (
  grant_id UUID PRIMARY KEY,
  link_id UUID NOT NULL REFERENCES studyzhouse_account_links(link_id) ON DELETE RESTRICT,
  course_id VARCHAR(128) NOT NULL,
  policy_version VARCHAR(64) NOT NULL,
  entitlement_basis VARCHAR(48) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error_code VARCHAR(64) NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT studyzhouse_grants_status_chk CHECK (status IN ('pending', 'accepted', 'failed', 'expired'))
);
CREATE INDEX IF NOT EXISTS studyzhouse_grants_due_idx
  ON studyzhouse_activation_grants (next_attempt_at) WHERE status = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS studyzhouse_grants_one_pending_idx
  ON studyzhouse_activation_grants (link_id, course_id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS studyzhouse_qualification_snapshots (
  link_id UUID NOT NULL REFERENCES studyzhouse_account_links(link_id) ON DELETE RESTRICT,
  course_id VARCHAR(128) NOT NULL,
  enrollment_id VARCHAR(128) NOT NULL,
  revision BIGINT NOT NULL,
  content_hash CHAR(64) NOT NULL,
  policy_version VARCHAR(64) NOT NULL,
  enrollment_status VARCHAR(32) NOT NULL,
  required_lessons INTEGER NOT NULL,
  completed_required_lessons INTEGER NOT NULL,
  required_tasks INTEGER NOT NULL,
  passed_required_tasks INTEGER NOT NULL,
  final_assessment_status VARCHAR(32) NOT NULL,
  qualification_status VARCHAR(32) NOT NULL,
  evidence_type VARCHAR(32) NOT NULL,
  qualified_at TIMESTAMPTZ NULL,
  source_updated_at TIMESTAMPTZ NOT NULL,
  last_event_id VARCHAR(128) NOT NULL,
  last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_sync_error_code VARCHAR(64) NULL,
  last_sync_attempt_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (link_id, course_id),
  CONSTRAINT studyzhouse_snapshots_revision_chk CHECK (revision >= 1)
);

-- Inbox: every authenticated event, including rejected ones. No raw payload is kept.
CREATE TABLE IF NOT EXISTS studyzhouse_qualification_events (
  event_id VARCHAR(128) PRIMARY KEY,
  payload_hash CHAR(64) NOT NULL,
  link_id UUID NULL,
  course_id VARCHAR(128) NULL,
  revision BIGINT NULL,
  source VARCHAR(16) NOT NULL DEFAULT 'event',
  outcome VARCHAR(16) NOT NULL,
  reason_code VARCHAR(64) NULL,
  attempts INTEGER NOT NULL DEFAULT 1,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT studyzhouse_events_outcome_chk CHECK (outcome IN ('applied', 'unchanged', 'stale', 'rejected')),
  CONSTRAINT studyzhouse_events_source_chk CHECK (source IN ('event', 'reconcile'))
);
CREATE INDEX IF NOT EXISTS studyzhouse_events_link_idx
  ON studyzhouse_qualification_events (link_id, course_id, revision);

-- Training-only protection. Rows start as 'proposed' and have no effect until approved; revoking restores
-- the previous state. A cohort never grants identity, company approval, payment or membership.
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
    status <> 'approved' OR (approved_at IS NOT NULL AND approved_by_user_id IS NOT NULL)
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
