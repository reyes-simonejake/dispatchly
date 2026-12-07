# db: API login role, PHP/12%/Manila, company lookups, settings, job reference, tokens, timeline
**Status:** done for all 9 handoff items (verified on PGlite WASM Postgres, not on a real Postgres server; see Verified / Not verified)
**Skills used (in order):** supabase-postgres-best-practices, prisma-orm-setup (Prisma 6.19.3 kept; no upgrade).
**MCPs used:** none (Neon not touched; Context7 not needed: only Prisma 6 features already used by the schema, validated with `prisma validate` and `migrate diff`).
**Branch:** `db/api-login-and-php-defaults` (based on `backend/foundation`). Local commits only, not pushed.
**Files changed:** `prisma/schema.prisma`, `prisma/migrations/20261207000{100..900}_*/migration.sql` (9 new), `prisma/seed.ts`, `prisma/verify.ts` (new), `prisma/package.json`, `prisma/README.md`, `pnpm-lock.yaml` (adds the `@dispatchly/shared` workspace link to `prisma`; outside my ownership, devops/backend please accept), this report, `handoffs/2026-12-07-db-to-backend.md`.

## Migrations (new; the three originals are untouched)
| Migration | Item | What |
|---|---|---|
| `20261207000100_api_login_role` | 1 | `dispatchly_api LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS ... IN ROLE dispatchly_app`, idempotent, **no password in git**. No policy or grant changed. |
| `20261207000200_php_defaults` | 2 | Defaults `'PHP'` on companies/quotes/invoices `currency`, `'Asia/Manila'` on `cities.timezone`; CHECKs `companies_currency_php`, `quotes_currency_php`, `invoices_currency_php`. Pre-launch rows labelled GBP are relabelled PHP first (amounts not converted: reseed). |
| `20261207000300_company_slug_lookup` | 3 | `companies.slug` (NOT NULL, unique, format CHECK), `companies.widgetKey` (nullable, unique, format CHECK), `app_company_by_slug(text) -> uuid`, `app_company_by_widget_key(text) -> uuid` (SECURITY DEFINER, `search_path = public, pg_temp`, `REVOKE ... FROM PUBLIC`, `GRANT EXECUTE` to `dispatchly_app`, return only the id). |
| `20261207000400_company_settings` | 4 | `companies.leadSlaMinutes int NOT NULL DEFAULT 15 CHECK 1..240`; `companies.defaultCityId uuid NULL` via composite FK `(defaultCityId, id) -> cities (id, companyId)` so it can only name one of the company's own cities (`ON DELETE/UPDATE RESTRICT`). |
| `20261207000500_job_reference` | 5 | `jobs.reference` (`JOB-000123`, format CHECK, unique `(companyId, reference)`), table `company_counters`, BEFORE INSERT trigger `jobs_assign_reference`, immutability trigger. Existing jobs are backfilled per company in creation order. |
| `20261207000600_invoice_last_reminder` | 8 | `invoices.lastReminderAt timestamptz(3) NULL`. |
| `20261207000700_refresh_tokens` | 6 | `refresh_tokens` with SYSTEM-only RLS; `app_refresh_token_lookup(hash)`. |
| `20261207000800_timeline_and_notes` | 7 | Enum `LeadEventKind`, `lead_events` (append-only), `customer_notes`; city-scoped RLS. |
| `20261207000900_working_hours_shape` | 9 | `users_working_hours_shape` CHECK via `app_working_hours_valid(jsonb)`. |
Every migration has a manual DOWN block. Schema and SQL are in sync: `prisma migrate diff --from-url <migrated db> --to-schema-datamodel schema.prisma --script` prints `-- This is an empty migration.`

## Design decisions worth reviewing
- **Login role:** `NOINHERIT` means the login has no table rights until `SET LOCAL ROLE dispatchly_app`; verified that a plain `SELECT` as `dispatchly_api` fails with "permission denied" (fail closed) and that switching to `dispatchly_app` works.
- **Job reference = counter row + trigger, not sequences.** Per-tenant sequences need runtime DDL, and one shared sequence leaks other tenants' volume. The trigger function is SECURITY DEFINER; `company_counters` has RLS on with no policy and no grant, so the app role cannot read or write it (tested: "permission denied"). The increment is in the inserting transaction (no gaps on rollback); concurrent inserts for one company serialise only on that company's counter row. The DB assigns the value: supplying a non-empty reference raises, and updating it raises. Prisma side: `reference String @default("")`, so `create` simply omits it.
- **Lookups reveal existence** of a slug / widget key / token hash (return the id or NULL). They are unguessable for hashes and public by nature for slug/widget key; the API must rate-limit the endpoints that call them.
- **`app_refresh_token_lookup(hash)` is an addition to item 6:** refresh starts from a presented token before the company is known, and the SYSTEM-only policy needs `app.company_id`. Same pattern as `app_login_lookup`.
- **lead_events / customer_notes write checks** (stronger than `leads`): the row's `cityId` must equal the parent lead's/customer's `cityId` (so a manager of city A cannot file under B), and the actor/author must be the caller unless ADMIN/SYSTEM. `lead_events` has no UPDATE/DELETE grant and an owner-level update trigger.
- **Working hours:** contract `{ "mon": [["08:00","12:00"],["13:00","17:00"]], ... }`, wall-clock in the user's city timezone, enforced by CHECK; `weeklyHours` = sum of interval lengths.
- **Breaking change for backend:** `companies.slug` is NOT NULL, so `apps/api/test/integration/rls.int.test.ts` (`company.createMany`) fails type-check and at runtime until it passes a slug. I did not edit `apps/api`.

## Indexes added
`companies_slug_key`, `companies_widgetKey_key` (unique); `jobs_companyId_reference_key` (unique); `refresh_tokens_tokenHash_key` (unique), `refresh_tokens (userId)`, `(familyId)`, `(expiresAt)`; `lead_events (leadId, at)`; `customer_notes (customerId, createdAt desc)`. EXPLAIN with `enable_seqscan=off` on the seeded data: slug lookup, refresh-token hash lookup and job-reference lookup each use their unique index (`Index Scan using companies_slug_key`, `refresh_tokens_tokenHash_key`, `jobs_companyId_reference_key`). Tables are tiny, so these plans prove index usability, not speed; I make no performance claim. No index on `lead_events.actorId` / `customer_notes.authorId` / `refresh_tokens.replacedById` yet (only used by SET NULL on user delete; users are soft-deleted).

## Seed (deterministic, fictional, Philippines)
Company "Lumbayan Demo Cleaning Co." (`slug lumbayan-demo`, fictional `widgetKey` `wk_` + 32 hex derived from a hash, `leadSlaMinutes` 15, default city Santa Aurelia); cities Santa Aurelia, Port Marisol, San Isidoro, Tanaw Bay (all `Asia/Manila`, invented 4-digit area codes). Services and BASE prices in pesos (stored as centavos): regular clean 1,200-2,400, deep clean 3,500-7,000, end of tenancy 6,000-12,000, office clean 4,000-15,000, carpet care 1,800-4,500, window clean 1,000-3,000; add-ons 300 / 200. Names are random pairings of common Filipino given names and surnames; emails `@example.test`; phones `+63 900 xxx xxxx` (unassigned prefix). Quote and invoice totals come from `computeTotals` (12% VAT on subtotal - discount, half away from zero) imported from `@dispatchly/shared`. Job start times fall on whole hours 08:00-16:00 Manila. New data: working hours on every user, 1,062 lead events, 37 customer notes, job references via the trigger. Counts: 1 company, 4 cities, 6 services, 25 users, 300 leads, 167 quotes, 141 jobs, 119 invoices, 100 payments.
`seed`/`reseed` now run `build:deps` (builds `@dispatchly/shared`, whose package `exports` resolves `dist` under Node/tsx).

## Verified (real runs, PGlite 17 served over `@electric-sql/pglite-socket`, owner = `postgres`)
- All 12 migrations apply from scratch (`applied ...000900_working_hours_shape`). Upgrade path also applied: old 3 migrations + legacy GBP company/job rows, then the 9 new ones: slugs backfilled, references `JOB-000001/2` per company, counters 2 and 1, currency CHECKs validated, next insert got `JOB-000003`, a later `currency = 'GBP'` update rejected.
- `prisma validate`, `prisma generate` (6.19.3) OK; drift check empty (above); `pnpm --filter @dispatchly/db typecheck` clean.
- `tsx seed.ts` -> `seeded: 1 company, 4 cities, 6 services, 25 users, 6 campaigns, 450 spend rows, 259 customers, 300 leads, 167 quotes, 141 jobs, 119 invoices, 100 payments, 1062 lead events, 37 customer notes`.
- **Determinism / clean reset:** table-by-table md5 of the whole database, taken after the first seed, after a second `seed`, and after `reset --seed`: all three `ALL 55992fe611a1ffac22718ecf59abd98e`.
- `tsx verify.ts` -> `21 passed, 0 failed` (login role flags and fail-closed switch; PHP defaults and CHECKs; quote and invoice totals equal `computeTotals` for every row; price bands; +63 phones; slug/widget lookups without a session incl. NULL/unknown; PUBLIC cannot EXECUTE; slug and widget format/uniqueness; SLA range, foreign-company default city rejected, default city undeletable; references sequential and counter-private, supplied/changed reference rejected; refresh tokens invisible and unwritable for ADMIN, CITY_MANAGER, STAFF, SUBCONTRACTOR and other companies, visible to SYSTEM, hash lookup; lead_events city/actor/append-only; customer_notes author rules; subcontractor and other-company see nothing; 9 malformed working-hours shapes rejected; `lastReminderAt` column).
- `pnpm --filter @dispatchly/api test:integration` against the migrated PGlite: **fails as shipped** (`Argument \`slug\` is missing`, 11 skipped) because of the NOT NULL slug. With a temporary, reverted local patch adding `slug` to the two fixture companies: `Test Files 1 passed (1) / Tests 11 passed (11)`. The patch is not committed (backend owns the file).
- `pnpm --filter @dispatchly/api lint` exit 0; `pnpm --filter @dispatchly/api test` -> `Tests 77 passed (77)`; `pnpm --filter @dispatchly/shared test` -> `Tests 52 passed (52)`. `pnpm --filter @dispatchly/api typecheck` **fails** only on `test/integration/rls.int.test.ts(56)` (`slug` missing), the same breakage.

## Not verified
- A real Postgres server (compose `postgres:19-alpine` or Neon): Docker daemon was not running. PGlite is single-session, so lock contention on `company_counters` under concurrent inserts is reasoned (row lock via `ON CONFLICT DO UPDATE`), not measured.
- Actually logging in as `dispatchly_api` with a password over TCP (PGlite has no password auth): role flags, membership and the fail-closed behaviour were checked via `SET ROLE`. `GET /health/ready` as that login was not run.
- `SET ROLE dispatchly_app` from a non-superuser owner on Neon (PG16+ grants the SET option to the role creator only in some setups): devops must confirm, as backend already noted.
- Neon MCP not used.

## Deferred
Nothing from the 9 items. Possible follow-ups, not done: indexes on the SET NULL FK columns above; a retention job for expired `refresh_tokens` (index on `expiresAt` exists); per-company numbering for `quotes` like `jobs.reference` if the web wants it.

## Needs from other roles
- **backend** (`handoffs/2026-12-07-db-to-backend.md`): add `slug` to test fixtures; switch to `app_company_by_slug` / `app_company_by_widget_key` / `app_refresh_token_lookup`; never send `jobs.reference`; set `DATABASE_URL` to `dispatchly_api`; derive `weeklyHours` from `workingHours`.
- **devops:** run `ALTER ROLE dispatchly_api PASSWORD ...` per environment (secret store), keep migrations on the owner URL, ensure CI runs `pnpm --filter @dispatchly/shared build` before `seed`/`verify` (the scripts do it), and confirm the `pnpm-lock.yaml` change.
- **qa:** `pnpm --filter @dispatchly/db verify` is available as a DB-level suite; the seed login for every user is still `demo-password`, company slug `lumbayan-demo`.
