# Freelancer readiness state model

One server projection describes where a freelancer stands: `GET /api/freelancer/readiness`. It returns 404 while the guided Overview is off.

Rules live in `backend/src/utils/freelancerReadinessModel.js` (no database access). Facts are collected in `backend/src/services/freelancerReadinessService.js`.

**The projection does not decide order eligibility.** It calls the same live gates as bidding and claiming, and reports their answer.

## Stages

| Stage | Complete when | Other states |
|---|---|---|
| `account` | First name, family name and verified email are present | `action_required` |
| `identity` | The central identity gate says verified | `waiting` in review; `action_required` when missing, rejected or a new photo is needed |
| `package` | A current package exists, not failed, cancelled or expired | `action_required` |
| `company_activation` | Company approved | `waiting`; `blocked` when rejected |
| `training` | StudyzHouse qualification accepted | See below. `required` is false for anyone outside enforcement |
| `orders` | The live gates allow orders | `locked` |

No stage can complete another. Qualification does not prove identity or payment, and payment does not prove training.

## Training states

| State | Meaning | Next action |
|---|---|---|
| `unavailable` | Integration off | None |
| `not_entitled` | Entitlement policy undecided, or email not verified | None |
| `not_linked` | No linked account | `start_training` |
| `link_pending` | Agreed here, not confirmed on StudyzHouse | `confirm_training_account` |
| `not_enrolled` | Linked, no state received | `continue_training` |
| `lessons_in_progress` | Required lessons remain | `continue_lessons` |
| `tasks_in_progress` | Required tasks remain | `continue_tasks` |
| `assessment_ready` | Lessons and tasks done | `take_final_assessment` |
| `assessment_review` | Submitted, in review, or passed but not yet qualified | None |
| `assessment_failed` | Not passed | `review_assessment_result` |
| `enrollment_inactive` | Suspended or cancelled | `contact_support` |
| `expired` | Qualification expired | `renew_qualification` |
| `revoked` | Qualification withdrawn | `contact_support` |
| `qualified` | Accepted, link active, course and policy recognised | None |

`syncDelayed` is true after a failed update or 48 hours without one. It changes only the wording.

## Phase

- `journey`: orders are not allowed. The guided view shows the next action, stages and exact blockers.
- `operational`: orders are allowed. The normal dashboard returns, with identity, package, training and membership cards.

## Membership countdown

| `countdown` | Meaning |
|---|---|
| `waiting_first_order` | Paid. Starts when the first real order is assigned |
| `waiting_trial_start` | Starter. Starts only when the freelancer starts it |
| `running` | Term in progress |
| `not_running` | Expired or stopped |
| `none` | No membership |

A bid, an application, training, or identity and profile changes never start or reset it.

## Controls

All are off by default and independent.

| Variable | Effect when on |
|---|---|
| `STUDYZHOUSE_INTEGRATION_ENABLED` | Linking, grants and event receiver |
| `STUDYZHOUSE_SHADOW_ENABLED` | Comparison report, totals only; no effect on users |
| `FREELANCER_GUIDED_OVERVIEW_ENABLED` | Readiness endpoint and guided Overview |
| `STUDYZHOUSE_ENFORCEMENT_ENABLED` | Requires qualification for new accounts. Also needs the date below |
| `LEGACY_COURSES_RETIRED` | Hides the web courses menu entry. Pages, records and mobile endpoints remain |

`STUDYZHOUSE_ENFORCEMENT_NEW_USERS_FROM` is the cutoff. Accounts created before it are never enforced. Without a valid date, nobody is.

| Setting | Use |
|---|---|
| `STUDYZHOUSE_ENTITLEMENT_POLICY` | `none` (default) or `verified_freelancers` |
| `STUDYZHOUSE_COURSE_POLICIES` | Accepted `courseId@policyVersion` pairs |
| `STUDYZHOUSE_BASE_URL`, `STUDYZHOUSE_LEARNER_URL` | API address, and the page a linked learner opens |
| `STUDYZHOUSE_INBOUND_KEY_ID`, `STUDYZHOUSE_INBOUND_SECRET` | Credentials StudyzHouse uses to call OrderzHouse |
| `STUDYZHOUSE_OUTBOUND_KEY_ID`, `STUDYZHOUSE_OUTBOUND_SECRET` | Credentials OrderzHouse uses to call StudyzHouse |
