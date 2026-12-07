# db -> qa
**Task:** regression cases for the Phase 2 database changes (branch `db/phase2-auth-and-dedupe`). Details and exact SQL: `handoffs/2026-12-07-db-to-backend-phase2.md`; report `roles/db/reports/2026-12-07-phase2-schema.md`.
**Already covered by `prisma/verify.ts` (63 checks, run on every PR that touches `prisma/`):** do not duplicate these; cover them from the API side once the endpoints exist.

## API-level cases to add when the endpoints land
1. **Dedupe through the API:** create a customer, then submit a lead for the same phone typed three ways (`0917 123 4567`, `+63 917 123 4567`, `63917...`) and once by email in capitals. Expect one customer and the lead linked to it. A direct customer create with a live duplicate phone returns 409.
2. **Dedupe race:** fire at least five parallel public lead submissions with the same phone (different fingerprints). Expect exactly one `customers` row for that phone and one lead per submission (or one lead in total if inside the 10 minute double-submit window). Needs a real Postgres (the PGlite harness serialises connections).
3. **Public intake:** unknown widget key (404), disabled widget (NULL key), a city or service of another company (422), invalid phone (422), raw IP in the fingerprint field (rejected), the 6th submission per fingerprint within an hour (429), double submit within 10 minutes returns the same lead. The response must contain ids and times only.
4. **Merge:** as CITY_MANAGER merge two customers of the same city (children move, duplicate disappears from lists, audit row exists); as STAFF (403); across cities the manager cannot see (403); merging an already merged customer (422).
5. **Cross-city isolation:** a manager of city A cannot read, merge or find-or-create around a customer or lead of city B. `lead_routing_decisions`, `lead_events` and `customers` lists contain only the caller's cities.
6. **Sessions cut-off:** after `app_revoke_sessions` (log out everywhere, password reset), an access token issued earlier gets 401 on any route; a token issued after it works; a STAFF user cannot revoke a colleague.
7. **Routing/SLA (needs backend):** the seeded overdue lead (Dindo Fajardo) is reassigned by the sweeper with a `SLA_BREACH` decision that has `previousAssigneeId`, a fresh `slaDueAt` and a timeline; running the sweeper twice does not reassign twice; a lead for a city/service with nobody eligible is escalated and still becomes overdue.

## Seed data you can rely on
Company slug `lumbayan-demo`, widget key printed by `SELECT "widgetKey" FROM companies`, password `demo-password`. Story customers: Rhea Imperial (phone `+63 900 003 0001`), Dindo Fajardo (`+63 900 003 0004`), Liza Quiambao (`+63 900 003 0005`), Nena Tolentino (`+63 900 003 0006`), Ramil Navarro (survivor `+63 900 003 0002`; retired duplicate `+63 900 003 0003`). Fictional people only, `@example.test` emails.

## Not provable on the PGlite harness
True parallel interleaving (find-or-create race, advisory-lock rate limit), the role pivot as `dispatchly_api` on a hosted Postgres, and plans on production-sized tables. CI uses a real Postgres 16 service: please keep the `verify` step there.
