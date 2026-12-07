# security → qa
**Task:** add one regression test per security finding, failing first where the fix is not merged yet.
**Why:** every finding needs a permanent test so a later migration or refactor cannot reopen it (roles/security/WORKFLOW.md).
**Exact change needed:** put these in `apps/api/test/integration` (real migrations, sessions as `dispatchly_app` with the API's `set_config`), except where noted:
1. SEC-01: STAFF cannot write `payments`, `invoices` or `invoice_lines`, and cannot set a job PAID. STAFF sees only its own `job_assignments` row. CITY_MANAGER still can.
2. SEC-02: STAFF/CITY_MANAGER `SELECT "passwordHash"`/`"totpSecretEnc"` → permission denied. Other users' `rateMinor` is not visible. A Leeds manager sees no Manchester-only users. `app_login_lookup` still works.
3. SEC-03: a subcontractor changing `addressId`, `cityId`, `customerId`, `scheduledStart` or `deletedAt` on its job is rejected. `status`, `startedAt`, `completedAt` and `notes` still work.
4. SEC-04: a subcontractor cannot INSERT or DELETE `checklist_items`. DONE is still rejected while any item is open.
5. SEC-05: cross-company (and cross-city) references on jobs, invoices, payments and refresh_tokens fail with 23503.
6. SEC-06 (unit, `apps/api/test/unit/env.test.ts`): `loadConfig` rejects `change-me` and secrets shorter than 32 chars with `NODE_ENV` unset or `development`. `OPENAPI_ENABLED` is false when unset.
7. SEC-07: an `audit_logs` insert with `actorId` ≠ caller fails. `DELETE FROM lead_routing_decisions` fails.
8. SEC-08 (unit): the production boot check refuses a superuser or BYPASSRLS `session_user`.
9. SEC-09 (web build check + API test): a non-demo build has no `setupWorker`, no `x-demo-persona` and no `mockServiceWorker.js`. The API ignores `x-demo-persona`.
10. SEC-10 (Phase 2): an old access token after deactivation or role change gets 401 on a non-`/me` route.
11. SEC-12 (web unit): the CSV cell function prefixes a leading TAB or CR.
12. SEC-13 (shared unit): `PageQuery` rejects `page` above the cap.
**How to retest:** the scratch probe `/private/tmp/claude-501/s/589896789367/scratchpad/sec/rls-probe.mjs` shows each attack query (P-numbers in the report). Port them as test cases.
**Acceptance:** tests exist and pass on the PRs that fix each finding. For the RLS items (1-5, 7), the tests are red on `main` before the db fix.
**Link:** roles/security/reports/2026-12-07-phase0-review.md
