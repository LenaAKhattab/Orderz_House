# Test evidence, Phase 02

2026-12-29. Everything ran on an isolated local Postgres database with the Staging table structure and invented users. Nothing ran against Production. Migration 224 has **not** been applied to Staging or Production.

**No exchange with a real StudyzHouse server has taken place.** The peer was a local HTTP simulator built from the shared contract. Joint acceptance is therefore open.

| Check | Result |
|---|---|
| Contract, controls and readiness rules | 20 of 20 pass |
| Integration on Postgres, with signed HTTP calls to the simulator | 24 of 24 pass |
| Backend unit suites | 55 failures, the same tests that fail before this phase, mostly for lack of a database address. `approvedIdentityExport.test.js` hangs in both versions and was left out |
| Membership, pantry, article and order suites on the isolated database (33 files) | 478 pass, 7 fail; the same 7 fail before this phase |
| Web suite | 682 of 682 pass |
| Web build, five languages | Pass; 100% complete |
| Flutter suite | 778 of 778 pass |
| Migration 224: applied twice, rolled back, applied twice again | Pass. Every other table kept the same rows and columns |

The two backend suite rows ran before the last changes: the recheck when an auction is resolved, and the `wait_for_training` action. The first two rows and the web rows are from the final code.

`marketplacePriorityAuctionPhase6Gate.test.js` cannot run on the current table structure: its own setup data breaks a plan constraint. This was already so. The auction recheck has its own test, but a complete auction was not run.

## Joint acceptance cases

"Joint" is the result required by the shared acceptance document, against both real applications. "OrderzHouse side" is local evidence only and does not replace it.

| Case | Joint | OrderzHouse side |
|---|---|---|
| C01 | BLOCKED | Pass: all 7 signature vectors match byte for byte |
| C02 | BLOCKED | Pass: changed path, body, key, time and reused nonce refused |
| C03 | BLOCKED | Pass as sender: parallel clicks share one grant |
| C04 | BLOCKED | Pass: agreement there alone gives a candidate, not a link |
| C05 | BLOCKED | Pass: wrong code and expired candidate refused, attempts limited |
| C06 | BLOCKED | Pass: a lost answer is repaired without a second link |
| C07 | BLOCKED | Pass: one student cannot serve two accounts. Reuse of an enrollment belongs to StudyzHouse |
| C08 | BLOCKED | Pass as receiver: 20 parallel copies apply once, stale and conflicting revisions refused |
| C09 | BLOCKED | Pass: all 13 invalid fixtures refused |
| C10 | BLOCKED | Pass: unlink survives an outage and is delivered later, no reactivation |
| C11 | BLOCKED | Partial: revocation and new qualification states tested, not the full cycle with the peer |
| C12 | BLOCKED | Partial: an unaccepted policy version is refused; no version change was run |
| C13 | BLOCKED | Not applicable: grading runs on StudyzHouse |
| C14 | BLOCKED | Not applicable: thresholds are applied by StudyzHouse. States are displayed correctly |
| C15 | BLOCKED | Pass: accepted rights kept, no first right granted, lost event repaired |
| C16 | BLOCKED | Pass: cohorts, paid waiting members, expired packages, new identity photo |
| C17 | BLOCKED | Pass for bid and first real order. Article applications checked in code only |
| C18 | BLOCKED | Partial: web in five languages and Flutter tests; no installed older app was run |
| C19 | BLOCKED | Pass on this side |
| C20 | BLOCKED | Needs an approved paid AI trial on StudyzHouse |

## Screenshots

11 screenshots come from the built web app and the real backend code on the isolated database. Every image is labelled as simulated. No page errors or overflow. The only failed request is the wrong code entered on purpose.

## Not verified

- Any real StudyzHouse server, and any shared Staging deployment
- The app on a real phone; no release was built
- German, Dutch and Romanian text by a native reader
- Load
