# Legacy training dependency replacement matrix

`course_assignments` and `marketplace_membership_required_course_id` are the old sources. The single replacement point is `externalTrainingRequirementService.js`. With enforcement off it answers without reading the database.

The required internal course stays **unset** and must not be used as a stopgap.

## 1. Order and membership paths

All of these are connected and off. When the rule is on, each one needs an accepted qualification or an approved protection cohort.

| Path | Checked when |
|---|---|
| Bidding and claiming | Applying |
| Article application and writer selection | Applying, and again at selection |
| Pantry bid, membership and legacy mode | Applying, and again at acceptance |
| Staff or client award of a bid or claim | Selection |
| Client pays for a selected bid | Before checkout opens. A completed payment is never refused |
| Direct admin assignment, WhatsApp approval, FAZAT | Assignment |
| Assignment offer | Sending, and again at acceptance |
| Elite Direct offer | Acceptance |
| Priority Auction | Bidding, and again when the winner is chosen. A skipped bidder gets the tokens back |
| Starter trial and membership activation request | Request |

An application sent before the rule started can still be selected.

**Not checked:** practice orders, work already assigned, deliveries, claims, earnings and settlements.

## 2. Displays and management

| Component | Replacement | State |
|---|---|---|
| Freelancer Overview | Guided Overview from the readiness projection | Built, off |
| Overview course start card, onboarding panel and readiness notice | Removed while the guided Overview is shown | Built, off |
| Web courses menu entry and badge; app courses tab and profile entry | Removed | Done 2026-12-30. Tables and records stay; old apps get 410 `INTERNAL_COURSES_RETIRED` |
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
- Installed apps show the server's Arabic message for `MEMBERSHIP_TRAINING_REQUIRED`; they have no training screen.
- The next app version has a training screen, a home card and Arabic and English text for every state. It hides course navigation only when the server says the courses are retired. **It has not been released.**
- Enforcement approved by the owner on 2026-12-30. Older apps show the server message, which points to orderzhouse.com.

## 4. Activation path correction

Approving a membership activation request used to start the paid term immediately. It now grants a waiting membership whose term starts at the first real order, the same as a Stripe purchase.

The request endpoint also accepted a payment date sent by the freelancer. It now ignores it.

Production has no activation requests, and the path cannot currently be completed, so no member is affected.

The wording that promised automatic activation after payment was corrected in the code and the five web languages. Plan text stored in the live database was not checked or changed.
