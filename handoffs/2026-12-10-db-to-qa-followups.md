# db -> qa
**Task:** regression cases for `db/phase2-followups`. Report `roles/db/reports/2026-12-10-phase2-followups.md`; contracts `handoffs/2026-12-10-db-to-backend-followups.md`.
**Already covered by `prisma/verify.ts` (77 checks, 14 new):** do not duplicate in SQL; cover from the API.

## API-level cases to add when the endpoints land
1. **Company list:** a worker started as SYSTEM registers a sweeper for every company (seed a second company) without any lead being routed. A STAFF, CITY_MANAGER or ADMIN token can never reach `app_system_company_ids` through any route.
2. **Messages isolation:** manager of city A cannot list city B messages; STAFF sees only their own notifications; SUBCONTRACTOR sees none; a message API cannot update or delete a row (405/403 and the row is unchanged).
3. **SLA story:** run the sweeper on the seeded overdue lead (Dindo Fajardo): a `SLA_BREACH_ALERT` message to the city manager with a `dedupeKey`; run the sweep twice and expect ONE message.
4. **Failed delivery:** the seed has a FAILED email (Nena Tolentino) with a SENT retry (`attempt` 2); the failed-delivery view must show the failure and the retry.
5. **TOTP:** enrol a user, log in with a valid code (ok), reuse the same code at once (401), a code from the next step (ok), a code more than 1 step old (401), two parallel logins with one code (exactly one succeeds).
6. **No secrets in messages:** a body containing `password:` or `token=` is rejected (422/500 mapped from `23514`), a normal "password was changed" sentence is accepted.

## Seed data you can rely on
8 messages: `LEAD_ASSIGNED` x2 (Dindo, Liza), `SLA_BREACH_ALERT` to the manager (Liza), `LEAD_REASSIGNED` x2 (Liza by SMS, Nena in-app), `FIRST_RESPONSE` SMS to Liza, and for Nena a FAILED email (attempt 1) plus the SENT retry (attempt 2). All `provider = demo-log`; customer rows carry a masked address.

## Not provable on the PGlite harness
True parallel `app_totp_consume_step` races and plans on large tables. CI uses a real Postgres 16.
