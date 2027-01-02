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
| `training` | StudyzHouse qualification accepted | See below. `required` is false when the rule does not apply to this person |
| `orders` | The live gates allow orders | `locked` |

No stage can complete another. The training entitlement (`trainingEntitlement`) and account restrictions (`restrictions`) are reported separately from the stages.

## Training states

| State | Meaning | Next action |
|---|---|---|
| `unavailable` | Integration off | None |
| `not_entitled` | No right to training under the chosen sources | None |
| `not_linked` | No linked account | `start_training` |
| `link_pending` | Started here, not yet agreed on StudyzHouse | `confirm_training_account` |
| `link_confirm` | Agreed there; the code must be entered here | `enter_confirmation_code` |
| `link_expired` | The link attempt ran out | `restart_linking` |
| `link_ending` | Ended here, StudyzHouse not yet informed | None |
| `linked` | Linked, no enrollment state received | `continue_training` |
| `track_unavailable` | The course is not ready on StudyzHouse | None |
| `lessons_in_progress` | Required lessons remain | `continue_lessons` |
| `tasks_in_progress` | Required tasks remain | `continue_tasks` |
| `tasks_revision` | A task needs revision | `review_tasks` |
| `assessment_ready`, `assessment_in_progress` | Final assessment open | `take_final_assessment` |
| `assessment_failed` | Not passed | `review_assessment_result` |
| `assessment_cooldown` | No attempts left for now | None |
| `result_processing` | Everything submitted, no result yet | `refresh_training` |
| `revoked` | Qualification withdrawn | `contact_support` |
| `qualified` | Qualification accepted | None |

The page shows lesson and task counts and the assessment state. It never shows a score: the contract does not provide one.

## Outages and freshness

- A first right to work needs a state verified within 24 hours. Otherwise the blocker is `training_verification_stale` with the action `refresh_training`.
- Once work has been accepted, an outage does not take the right away. A revocation does.
- `syncDelayed` is true after a failed update or 24 hours without one. It changes only the wording.
- If the training tables cannot be read while the rule is on, the gates answer 503 `TRAINING_STATUS_UNAVAILABLE`. Nobody is let through by accident.

## Who the rule applies to

Everyone, from `STUDYZHOUSE_ENFORCEMENT_STARTS_AT`, except members of an **approved** protection cohort. A registration date alone never exempts anyone. A cohort exempts from training only; every other gate still applies. Proposals have no effect until approved, and approval can be revoked. A Super Admin can also approve one named person for training done elsewhere (`freelancer_admin_approvals`, reason `admin_approved`). It is reported as `required: false`, never as qualified, because installed apps hold work back while training is required and not `qualified`. StudyzHouse synchronization does not read or write it.

An application sent before the start time can still be selected.

## Membership countdown

| `countdown` | Meaning |
|---|---|
| `waiting_first_order` | Paid. Starts when the first real order is assigned |
| `waiting_trial_start` | Starter. Starts only when the freelancer starts it |
| `running` | Term in progress |
| `not_running` | Expired or stopped |
| `none` | No membership |

Payment, identity approval, training, a bid or an application never start or reset it.

## Controls

All are off by default and independent.

| Variable | Effect when on |
|---|---|
| `STUDYZHOUSE_INTEGRATION_ENABLED` | Linking, grants and event receiver |
| `STUDYZHOUSE_SHADOW_ENABLED` | Comparison report, totals only; no effect on users |
| `FREELANCER_GUIDED_OVERVIEW_ENABLED` | Readiness endpoint and guided Overview |
| `STUDYZHOUSE_ENFORCEMENT_ENABLED` | Requires qualification for new work. Also needs the start time below |

| Setting | Use |
|---|---|
| `STUDYZHOUSE_ENFORCEMENT_STARTS_AT` | Start of the rule. Missing or invalid means it has not started |
| `STUDYZHOUSE_ENTITLEMENT_SOURCES` | `valid_package`, `training_purchase` or both. Empty by default: nobody is entitled |
| `STUDYZHOUSE_COURSE_POLICIES` | Accepted `courseId@policyVersion` pairs; the first is offered to new learners |
| `STUDYZHOUSE_API_ORIGIN`, `STUDYZHOUSE_BROWSER_ORIGIN` | StudyzHouse server and learner site. HTTPS only outside local tests |
| `STUDYZHOUSE_INBOUND_KEY_ID`, `STUDYZHOUSE_INBOUND_SECRET` | Credential StudyzHouse uses to call OrderzHouse |
| `STUDYZHOUSE_INBOUND_PREVIOUS_KEY_ID`, `STUDYZHOUSE_INBOUND_PREVIOUS_SECRET` | Old inbound credential, only during a key rotation |
| `STUDYZHOUSE_OUTBOUND_KEY_ID`, `STUDYZHOUSE_OUTBOUND_SECRET` | Credential OrderzHouse uses to call StudyzHouse |

## Operations

- **Sync:** `node scripts/studyzhouseSync.js`, intended every 5 minutes. **It is not scheduled yet.** It delivers pending unlinks and repairs missed events. Exit code 2 means an operator should look.
- **Support, Super Admin only:** `GET /api/super-admin/users/:userId/training-link` shows links. `POST …/training-link/end` ends one, with a reason and the admin's password. There is no reset and no way to mark training as passed.
- **Freelancer:** `POST /api/freelancer/training/link`, `…/link/refresh` and `…/link/confirm`.
