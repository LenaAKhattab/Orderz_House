# OrderzHouse and StudyzHouse integration contract V1

Status: **proposal from OrderzHouse.** The three endpoints and the 19 fields come from the shared brief. Everything marked *proposed* needs StudyzHouse's agreement before either side goes live.

StudyzHouse owns courses, enrolment, tasks, assessment and qualification. OrderzHouse owns identity, payment, packages, company approval and order eligibility. Neither side decides for the other.

## 1. Endpoints

| Direction | Request | Purpose |
|---|---|---|
| OrderzHouse to StudyzHouse | `POST /integrations/orderzhouse/v1/activation-grants` | Offer a course to one linked learner |
| OrderzHouse to StudyzHouse | `GET /integrations/orderzhouse/v1/qualifications/:linkId/:courseId` | Read the current state (reconciliation) |
| StudyzHouse to OrderzHouse | `POST /integrations/studyzhouse/v1/qualification-events` | Report a state change |

The OrderzHouse receiver is mounted under `/api`, so its full path is `/api/integrations/studyzhouse/v1/qualification-events`. The signature covers the full path.

HTTPS only. OrderzHouse accepts plain HTTP only for localhost outside production.

## 2. Authentication (*proposed*)

Each direction has its own key id and its own secret of at least 32 characters. OrderzHouse refuses to run if both secrets are equal.

| Header | Value |
|---|---|
| `X-Integration-Key` | Key id for this direction |
| `X-Integration-Timestamp` | Unix time in seconds, 10 digits; at most 300 seconds of difference |
| `X-Integration-Nonce` | 16 to 128 letters, digits or hyphens; used once |
| `X-Integration-Signature` | HMAC-SHA256 of the string below, in hex |
| `Idempotency-Key` | On activation grants only; equals `grantId` |

```
{timestamp}.{nonce}.{METHOD}.{path and query}.{sha256 hex of the raw body}
```

An empty body uses the SHA-256 of an empty string. Sign the exact bytes sent. A retry needs a new timestamp, nonce and signature, with the **same** `eventId` or `grantId`.

## 3. Account linking

1. The signed-in freelancer agrees to linking on OrderzHouse. OrderzHouse creates two random UUIDs: `linkId` and `orderzSubjectId`.
2. OrderzHouse sends an activation grant. It carries no name, email or phone number.
3. StudyzHouse returns a one-time `activationUrl` (*proposed*), on the same origin as its API.
4. The learner opens it, **signs in to StudyzHouse and confirms the link**. StudyzHouse must not link by email.
5. The first qualification event carries the `studentId`. OrderzHouse stores it permanently for that link.

One student can be linked to only one OrderzHouse account. StudyzHouse must send no event before step 4 is complete.

### Activation grant

Request: `grantId`, `schemaVersion`, `linkId`, `orderzSubjectId`, `courseId`, `policyVersion`, `issuedAt`, `expiresAt`. A grant is valid for 72 hours.

Response, any 2xx status: `grantId` (must match), `activationUrl`, `expiresAt`. The same `grantId` must always return the same grant.

A 408, 429 or 5xx response, or no response within 8 seconds, is retried after 1, 4, 16, 64 and 256 minutes. Any other error is final.

## 4. Qualification state

The event body and the `GET` response use the same 19 fields. All are required and no others are accepted.

| Field | Rule |
|---|---|
| `eventId` | Unique per change. The same id must always carry the same content |
| `schemaVersion` | `"1"` |
| `revision` | Integer from 1, rising with every change to the same `linkId` and `courseId` |
| `linkId`, `orderzSubjectId` | UUIDs from the grant |
| `studentId`, `enrollmentId`, `courseId` | Stable opaque ids, up to 128 characters |
| `enrollmentStatus` | *proposed*: `active`, `completed`, `suspended`, `cancelled` |
| `policyVersion` | Version of the qualification rules, up to 64 characters |
| `requiredLessons`, `completedRequiredLessons` | Integers; completed cannot exceed required |
| `requiredTasks`, `passedRequiredTasks` | Integers; passed cannot exceed required |
| `finalAssessmentStatus` | *proposed*: `locked`, `ready`, `submitted`, `under_review`, `passed`, `failed` |
| `qualificationStatus` | *proposed*: `not_qualified`, `qualified`, `revoked`, `expired` |
| `evidenceType` | *proposed*: `none`, `human_reviewed`, `verified_assessment` |
| `qualifiedAt` | Time with zone, or `null` |
| `updatedAt` | Time with zone, not in the future |

`qualified` is accepted only when all of these hold: every required lesson and task is complete, the final assessment is `passed`, the enrolment is `active` or `completed`, `qualifiedAt` is set, and the evidence is `human_reviewed` or `verified_assessment`. Mock, self-reported and unknown evidence is rejected in every environment.

Each message carries the **full state**, so a later message repairs a lost one. The `GET` response returns the latest state with the `eventId` of the change that produced it.

## 5. Receiver results

| Status | `outcome` | Meaning | Sender should |
|---|---|---|---|
| 200 | `applied` | Stored | Stop |
| 200 | `unchanged` | Same revision and content | Stop |
| 200 | `stale` | A newer revision is already stored | Stop |
| 200 | `duplicate` | This `eventId` was already processed | Stop |
| 401 | | Key, signature, time or nonce refused | Fix, then resend |
| 404 | | Integration is off | Retry later |
| 409 | `rejected` | `EVENT_ID_CONFLICT` or `REVISION_CONFLICT`: same id or revision with different content | Investigate |
| 422 | `rejected` | See the codes below | Fix the cause; the same event may be resent |
| 429, 5xx | | Temporary | Retry with increasing delays |

Codes for 422:

- **Message:** `INVALID_PAYLOAD`, `UNSUPPORTED_SCHEMA_VERSION`, `UNEXPECTED_FIELD`, `MISSING_FIELD`, `INVALID_FIELD`, `EVIDENCE_NOT_ACCEPTED`, `QUALIFICATION_INCONSISTENT`
- **Account:** `LINK_UNKNOWN`, `LINK_REVOKED`, `SUBJECT_MISMATCH`, `STUDENT_MISMATCH`, `STUDENT_ALREADY_LINKED`
- **Course:** `COURSE_POLICY_NOT_ACCEPTED`, `COURSE_NOT_GRANTED`, `ENROLLMENT_MISMATCH`
- **State:** `EXPLICIT_REVOCATION_REQUIRED`: a qualified learner can only become `revoked` or `expired`, never silently `not_qualified`

Limits: 16 KB per message and 600 requests a minute.

## 6. Outages

OrderzHouse keeps the last accepted state and labels it as the last known result. An outage never becomes a failure and never removes a right. A person with no accepted state is not qualified. Order requests read local data only and never call StudyzHouse.

Reconciliation reads the state of links that have been silent for 24 hours, through `scripts/studyzhouseSync.js`. It is not scheduled yet.

## 7. Data that must never be exchanged

Names, emails, phone numbers, passwords, identity documents, raw submissions, payments, prices or membership details.

## 8. Open questions for StudyzHouse

1. Are the enum values and the signing format accepted?
2. Is `activationUrl` returned in the grant response, on the same origin as the API?
3. Can a learner re-enrol with a new `enrollmentId`? V1 rejects a changed `enrollmentId`.
4. What are the real `courseId` and `policyVersion` values? When a policy changes, do earlier qualifications stay valid?
5. Can a qualification expire? If so, after how long?
6. Which page should a linked learner open to continue?
7. Who unlinks an account linked by mistake, and how is StudyzHouse told? V1 has no unlink endpoint.

## 9. Fixtures

All values in `fixtures/` are invented.

| File | Content |
|---|---|
| `activation-grant.request.json`, `activation-grant.response.json` | One grant |
| `qualification-events.valid.json` | 7 events in order: enrolment to qualification, then revocation, with a duplicate and a late event |
| `qualification-events.rejected.json` | 15 events that must be refused, with the expected code |

Apply the valid events in order before the rejected ones.
