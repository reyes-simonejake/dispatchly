# db -> backend
**Task:** what the API must change for the security fixes on `db/security-rls-fixes` (SEC-01, 02, 03, 04, 05, 07). Report: `roles/db/reports/2026-12-07-security-rls-fixes.md`.
**Why it matters to you:** `/me` still works unchanged, but the next endpoint that reads `users` the usual way will fail with "permission denied".

## Do now
1. **Never read `users` with an implicit column list through the app role.** `passwordHash`, `totpSecretEnc` and `rateMinor` are not readable (column privileges), and Prisma selects every column unless told otherwise, so `tx.user.findMany()` or `findFirst()` without `select` fails with `permission denied for table users` (SQLSTATE 42501). Either set `select` everywhere, or (simpler) construct the client with a global omit: `new PrismaClient({ omit: { user: { passwordHash: true, totpSecretEnc: true, rateMinor: true } } })` (Prisma 6.19). `create` and `update` also need a `select`/`omit` so they do not `RETURNING` the secrets. `me.controller.ts` already uses `select` and is fine (integration tests: 11/11).
2. **Credentials, 2FA and pay rate go through functions** (call them with tagged `$executeRaw`/`$queryRaw`, parameterised):
   - Read credentials: `app_login_lookup(companyId, email)` (unchanged). It is the only reader of `passwordHash` / `totpSecretEnc`.
   - Change: `SELECT app_set_password_hash(userId, hash)`, `SELECT app_set_totp_secret(userId, enc)`: allowed for the user themself or ADMIN/SYSTEM, company taken from the session (so call inside the request transaction or `runAsSystem(companyId)` for login rehash). Errors: 42501 not allowed, P0002 `user not found`.
   - Pay rate: `SELECT id, "rateMinor" FROM app_user_rates()` (ADMIN/SYSTEM all, a user their own, CITY_MANAGER users sharing a city); change with `SELECT app_set_user_rate(userId, rate)` (ADMIN/SYSTEM only, rate >= 0, NULL clears it).
   - Creating a user: plain `INSERT` still accepts `passwordHash` and `rateMinor` (admin only, via RLS). You just cannot read them back.
3. **Do not treat a malformed password hash as a 500.** On a non-local database the seed gives the ADMIN an unusable hash (`!seed-admin-login-disabled-on-non-local-database`). Verification against it must fail the login cleanly.
4. **`SEED_TOKEN_SECRET`:** set it (16+ chars) wherever you need repeatable seeded quote tokens in tests; otherwise tokens are random per seed run.

## Who can do what now (RLS answers; the API still checks first)
| Table | ADMIN / SYSTEM | CITY_MANAGER | STAFF | SUBCONTRACTOR |
|---|---|---|---|---|
| `invoices`, `invoice_lines` | read + write | read + write, own cities | none | none |
| `payments` | read + write | read only | none | none |
| `jobs` | read + write | read + write, own cities | read + progress update, assigned jobs | same as STAFF |
| `job_assignments` (payout) | all | own cities | own row | own row |
| `checklist_items` | all; add/delete only while job is `SCHEDULED` | same, own cities | read + tick, assigned jobs, until DONE | same as STAFF |
| `users`, `user_cities`, `user_services` | all | self + users sharing a city | self + users sharing a city | self |
Field-role job update: only `status, startedAt, completedAt, onSiteMinutes, notes, customerConfirmedAt, updatedAt` (same as `CrewJobUpdateInput`), and status only `SCHEDULED/IN_PROGRESS -> IN_PROGRESS/DONE`. Checklist tick: `done`, `doneAt`, `doneById = caller` (or `done=false` with `doneById` NULL).

## New error codes to map
| SQLSTATE | Message contains | Meaning | Suggested |
|---|---|---|---|
| 42501 | `field roles may only update progress fields` / `cannot move job` / `only tick checklist items` / `ticked as the signed-in user` / `cannot move to another job` | field role went outside its allowed update | 403 |
| 42501 | `lead_routing_decisions is append-only` | direct delete of a routing decision | 409 |
| 23503 | `..._companyId_fkey` / `..._companyId_cityId_fkey` | row references another company's or city's parent | 422 (reference not found) |
| 42501 | `permission denied for table users` | secret column read (a bug in the query) | 500, fix the query |
| P0002 | `user not found` | setter on an unknown user or other company | 404 |
Row-level denials (empty results or `new row violates row-level security policy`) keep their current mapping.

## Foreign keys are composite now
Prisma relations carry `fields: [x, companyId]` (and `cityId` for ten city-scoped links). `prisma generate` keeps `*UncheckedCreateInput` with scalar ids, so `create({ data: { companyId, customerId, ... } })` is unchanged; nested `connect` now needs the company too. Prisma warns about `SetNull` on these relations; that is expected. Any new tenant table must use the same composite FK pattern (the `verify` suite fails otherwise).

## How to retest
```
pnpm --filter @dispatchly/db generate
pnpm --filter @dispatchly/db migrate:deploy      # owner URL
pnpm --filter @dispatchly/db seed && pnpm --filter @dispatchly/db verify     # expect 44 passed, 0 failed
pnpm --filter @dispatchly/api typecheck && pnpm --filter @dispatchly/api test && pnpm --filter @dispatchly/api test:integration
```
Needs PostgreSQL 15 or newer (`ON DELETE SET NULL (col)`).
