# Backend report: lead detail robustness (D1, D2)

Branch `backend/lead-detail-robustness`. Files: `apps/api/src/leads/lead-mapper.ts`, `staff-events.ts`, `leads.service.ts`, `apps/api/src/customers/customers.service.ts`.

## D1: GET /leads/:id 500 on stored routing decisions of an older shape
- Cause: `toLeadDetail` parsed stored `candidates` JSON with the strict contract; rows without `openLeads` failed.
- Fix (read path only): `normalizeCandidates` (pure) reads stored candidates leniently. Missing or bad `openLeads`, `capacity`, `weight` become 0; an over-long `reasons` list is trimmed; an unusable entry is dropped. Each decision and each event is `safeParse`d on its own: a bad one is omitted and logged once with the row id and lead id (no names, no contact data); the rest of the response is returned.
- Contract unchanged. `RoutingCandidate` and `RoutingDecision` in `packages/shared` stay strict, and the router and manual reassign still write the full shape.
- Other stored-JSON reads: the only JSON column an endpoint reads back is `lead_routing_decisions.candidates`. Audit `before/after` and messages are write-only in the API; the customer timeline maps typed columns. Nothing else needed hardening.
- Tests: `apps/api/test/unit/lead-detail-robustness.test.ts` (legacy rows, junk, trimmed reasons, bad decision or event omitted) and an integration case with a legacy-shaped row in `security-staff.int.test.ts`.

## D2: STAFF saw the first owner's routing text in events and the customer timeline
- New pure rule `staffMaySeeEvent` (SEC-17): for STAFF an ASSIGNED event is shown only if they wrote it, or it is the automatic line that is the explanation of a routing decision that gave THEM the lead. Applied in `GET /leads/:id` `events` and `GET /customers/:id/timeline`. Managers and admins are unchanged, and so are other event kinds.
- Response shape unchanged; staff just get fewer ASSIGNED items. The routing panel still says "Assigned to you by a manager".
- Tests: unit (the rule) and integration (a handed lead: no first-owner text in events or timeline; the manager still sees it).

## Verification
- `typecheck`, `lint`, unit tests (296 plus new) green; integration for security-staff, inbox-customers, leads-routing green on a throwaway PGlite.
- QA repro on a fresh PGlite seeded from main (seed unfixed): signed in as tess.lumibao.5@example.test, `GET /leads?pageSize=100` gave 60 leads; `GET /leads/:id` for all 60: 60 x 200, 0 x 500.

## Notes
- No schema change needed. The seed should still write the full candidate shape (db role); the API no longer depends on it.
- Throwaway scratchpad processes (PGlite 55491, Redis 55492, API 55493) were left running; I did not kill any process.
