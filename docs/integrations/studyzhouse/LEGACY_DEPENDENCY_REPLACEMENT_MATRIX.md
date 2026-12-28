# Legacy training dependency replacement matrix

`course_assignments` and `marketplace_membership_required_course_id` are the old sources. The single replacement point is `externalTrainingRequirementService.js`. With enforcement off it answers without reading the database.

The required internal course stays **unset** and must not be used as a stopgap.

## 1. Order and membership paths

| Path | Old check today | With enforcement, for new accounts | Phase 01 state |
|---|---|---|---|
| Bidding | Skipped; no course set | Qualification required, with or without a membership | Connected, off |
| Claiming | Skipped | Same | Connected, off |
| Article application | Skipped; engine off | Same | Connected through the shared gate, off |
| Pantry membership bid | Skipped; mode off | Same | Connected through the shared gate, off |
| Starter trial | Always refused: no course set | Qualification required | Connected, off |
| Membership activation request | Always refused: no course set | Qualification required | Connected, off |
| Direct admin assignment | None | None | **Unchanged; decision needed** |
| WhatsApp order approval | None | None | **Unchanged; decision needed** |
| Assignment offers and acceptance | None | None | **Unchanged; decision needed** |
| FAZAT assignment | None | None | **Unchanged; decision needed** |
| Pantry, legacy mode | None | None | **Unchanged; decision needed** |
| Elite Direct, Priority Auction | None; off | None | **Unchanged; decision needed** |
| Staff award of an earlier bid | None | None | Unchanged; protects work already submitted |
| Practice orders | None | None | Unchanged; separate from professional training |

For existing accounts, Starter trials and activation requests stay refused as they are today.

Active orders, deliveries, claims and settlements do not use the new check.

## 2. Displays and management

| Component | Replacement | Phase 01 state |
|---|---|---|
| Freelancer Overview | Guided Overview from the readiness projection | Built, off |
| Overview course start card, onboarding panel and readiness notice | Removed while the guided Overview is shown | Built, off |
| Web courses menu entry and badge | `LEGACY_COURSES_RETIRED` | Built, off |
| Web course pages | Archive in a later phase | Unchanged |
| Dashboard course totals, trust points, profile completion, achievements | Decide whether earned values remain | Later phase |
| Onboarding facts and banners | Read the projection | Later phase |
| Admin and Super Admin user management (training view, filters, manual completion) | Read-only StudyzHouse status; old completion shown as history | Later phase |
| Super Admin course management and figures | Archive | Later phase |
| Activation engine training facts | Read the projection; engine is off | Later phase |
| Course notifications | Stop new course assignments first; keep old notifications readable | Later phase |
| Legacy invite training waiver | Map to an approved cohort or retire | Decision needed |
| Role change (deletes course rows today) | Archive instead of deleting | Later phase; fix before retirement |
| Identity completion reason `external_training` | Rename so it cannot be mistaken for StudyzHouse evidence | Later phase |
| Training packages and orders | Unrelated to qualification | Unchanged |

## 3. Mobile compatibility

- All old course endpoints stay available with the same responses.
- A refused action returns the existing code `MEMBERSHIP_TRAINING_REQUIRED`. Installed apps do not have special handling for it: they show the server's Arabic message. An English translation in the app needs a release.
- The app has no guided Overview yet. **Do not enforce before an app release can lead the user to StudyzHouse.** Otherwise the app points them to old courses that no longer help.
- Flutter text and screens were not changed in this phase.

## 4. Activation path correction

Approving a membership activation request used to start the paid term immediately. It now grants a waiting membership whose term starts at the first real order, the same as a Stripe purchase.

The request endpoint also accepted a payment date sent by the freelancer. It now ignores it.

Production has no activation requests, and the path cannot currently be completed, so no member is affected.
