# Test evidence

2026-12-28. Everything ran on an isolated local Postgres database with the Staging table structure and invented users. Nothing ran against Production. Migration 224 has **not** been applied to Staging or Production.

| Check | Result |
|---|---|
| Contract, controls and readiness rules | 20 of 20 pass |
| Integration on Postgres | 16 of 16 pass |
| Backend unit suite, including the 20 above | 984 pass, 0 fail |
| Membership, pantry and article suites | 285 pass, 6 fail; the same 6 fail on unchanged `main` |
| Frontend suite | 681 pass, 0 fail |
| Five web languages | 100% complete, no mismatched keys |
| Web production build | Pass |
| ESLint on changed frontend files | 1 error, already on `main` (`FreelancerDashboardLayout.jsx`, institution membership effect) |
| Migration 224 applied twice | Pass |

All rows are from the final code except the membership, pantry and article suites, which ran before three late changes: added readiness response fields, the Arabic refusal message, and shared web wording for it. A 137-test dashboard and membership group was rerun after the first of these and showed the same failures as `main`.

## Required scenarios

| Scenario | Proven result |
|---|---|
| Grandfathered freelancer | Proposal has no effect; approval protects; revocation reverses it |
| Paid member waiting to start | Dates untouched; qualification does not start the term |
| Starter | New account blocked until qualified; existing behaviour unchanged |
| New freelancer | Blocked on bid, claim and Starter until qualified |
| Identity recapture | Blocks orders; training and membership dates unchanged |
| Expired membership | Stays expired after qualification |
| StudyzHouse unavailable | Nothing lost; grant retried; missed event repaired |
| Duplicate and late events | 20 parallel copies applied once; newest revision wins |
| Bid | Never starts the countdown. Article applications were checked in code only: the hook runs when a writer is assigned, not when applying |
| First real order | Starts the countdown exactly once |
| Wrong account, course, policy or evidence | Refused with the exact code |
| Signature, replay and clock | Refused; receiver returns 404 when off |

## Screenshots

The 10 screenshots come from the built web app and the real backend code on the isolated database. StudyzHouse was **simulated with contract fixtures**, and every image says so. One shows the real result when StudyzHouse cannot be reached. No page errors or failed requests were recorded.

## Not verified

- No exchange with a real StudyzHouse server
- No deployment to the shared Staging environment
- No Flutter changes or app tests
- German, Dutch and Romanian text passed automatic checks only, without a native reader
- No load test
