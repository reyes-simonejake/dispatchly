# Frontend to QA: Phase 3 selectors and flows
Mock mode tokens: `/quote/demo-open|demo-expired|demo-accepted|demo-declined`. Personas: usr-morgan admin, usr-dana/usr-theo city managers, usr-rosa STAFF, usr-fernhollow SUBCONTRACTOR.
test ids: `conflict-dialog`, `board-notice`, `done-blocked`, `finish-blocked`, `finish-reason`, `crew-action-bar`, `crew-job`, `outside-area`, `quote-money`, `suggestion-why`, `valid-until`, `state-accepted`, `state-declined`, `state-expired`.
Flows: keyboard reschedule into a clash then override with reason; board DONE blocked until required checklist ticked; crew start, tick, photo, finish at 360; STAFF never sees price; accept and decline a public quote; booking with postcode 9000 shows outside-area.

## E2E that must change (PR CI, e2e job fails only on these; I cannot edit e2e/)
The crew Today screen is replaced by the Phase 3 design (checklist gate, "I'm finished" button, no hold-to-finish). Update:
- `a11y.spec.ts` Today `ready`: wait for heading `/jobs? to go/` and a "Start cleaning" button instead of "Hold to finish".
- `data-modes.spec.ts` ?data=empty Today: empty-state copy changed.
- `flows.spec.ts` "Today view for a cleaner" (5 tests): start via "Start cleaning" (goes to /today/:jobId), tick required checklist steps, then "I'm finished"; finish is disabled with `finish-reason` text until required steps are ticked.
- `smoke.spec.ts` staff nav (Today, My jobs) and the role-switcher home screen: STAFF "My schedule" calendar entry removed.
