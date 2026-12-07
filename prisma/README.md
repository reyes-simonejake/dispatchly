# prisma

Owner: **db**. Schema, migrations (incl. RLS), deterministic seed.

| File | What |
|---|---|
| `schema.prisma` | Prisma 6 schema v1. Enums Role / LeadStatus / JobStatus / LeadChannel match `packages/shared`. |
| `migrations/20260101000000_init` | Generated from the schema (`prisma migrate diff --from-empty`). |
| `migrations/20260101000100_invariants` | CHECK constraints (money totals, lead owner + SLA), partial indexes, triggers (attribution immutable, job DONE/PAID guards, append-only logs). |
| `migrations/20260101000200_rls` | Row-level security: tenant + city + role policies, session helper functions, `dispatchly_app` role, login lookup function. |
| `migrations/20261207000100_api_login_role` | `dispatchly_api` LOGIN role (NOINHERIT member of `dispatchly_app`). |
| `migrations/20261207000200_php_defaults` | PHP currency + `Asia/Manila` defaults, `currency = 'PHP'` CHECKs. |
| `migrations/20261207000300_company_slug_lookup` | `companies.slug`, `companies.widgetKey`, `app_company_by_slug()`, `app_company_by_widget_key()`. |
| `migrations/20261207000400_company_settings` | `companies.leadSlaMinutes` (1..240), `companies.defaultCityId` (composite FK, same company only). |
| `migrations/20261207000500_job_reference` | `jobs.reference` (`JOB-000123`, unique per company), `company_counters`, trigger. |
| `migrations/20261207000600_invoice_last_reminder` | `invoices.lastReminderAt`. |
| `migrations/20261207000700_refresh_tokens` | `refresh_tokens` (SYSTEM-only RLS), `app_refresh_token_lookup()`. |
| `migrations/20261207000800_timeline_and_notes` | `lead_events` (append-only), `customer_notes`; city-scoped RLS. |
| `migrations/20261207000900_working_hours_shape` | CHECK on the `users.workingHours` JSON shape. |
| `seed.ts` / `reset.ts` / `db-reset.ts` | Deterministic fictional seed (Philippines, PHP, 12% VAT); guarded reset. |
| `verify.ts` | RLS / constraint / trigger / seed-arithmetic checks; every mutation is rolled back. |

## Commands (from repo root)
```
pnpm --filter @dispatchly/db generate
pnpm --filter @dispatchly/db migrate:deploy     # apply migrations (needs DATABASE_URL, owner role)
pnpm --filter @dispatchly/db seed               # resets, then seeds
pnpm --filter @dispatchly/db reset              # empty all tables (local/dev DB only)
pnpm --filter @dispatchly/db reseed
pnpm --filter @dispatchly/db verify             # needs a migrated + seeded LOCAL/dev database (owner URL)
```
`seed` and `reseed` first build `@dispatchly/shared` (`build:deps`): the seed computes quote/invoice totals with
`computeTotals` from that package, so seeded rows equal what the API computes (12% VAT, half away from zero).
`reset` refuses non-local hosts unless `ALLOW_REMOTE_RESET=1` (use only for a dev/throwaway branch).
Seed login password for every seeded user: `demo-password`.

## How the app uses RLS
The API connects as `dispatchly_app` (not the owner, no BYPASSRLS). In **every request transaction**, before any query:
```ts
await tx.$executeRaw`SELECT set_config('app.company_id', ${companyId}, true),
  set_config('app.user_id', ${userId}, true), set_config('app.role', ${role}, true),
  set_config('app.city_ids', ${cityIds.join(",")}, true)`;
```
`true` = transaction-local (safe with pooling). Values come from the verified token, never from request input.
`role` is `ADMIN | CITY_MANAGER | STAFF | SUBCONTRACTOR`, or `SYSTEM` for trusted server work (webhooks, workers,
public lead intake). ADMIN/SYSTEM see all cities in their company; others only `app.city_ids`. Unset context = zero rows.
Login: call `app_login_lookup(companyId, email)` (SECURITY DEFINER) before a session exists.

## Connecting as the API (`dispatchly_api`)
Two roles, on purpose:
- `dispatchly_app` is `NOLOGIN` and owns the table privileges. RLS policies apply to it (no BYPASSRLS, not the owner).
- `dispatchly_api` is `LOGIN NOINHERIT` and only a **member** of `dispatchly_app`. The API connects as it and runs
  `SET LOCAL ROLE dispatchly_app` in every request transaction (`DB_APP_ROLE=dispatchly_app`). Because of `NOINHERIT` the
  login itself has **no** table rights: a code path that forgets the switch gets "permission denied" instead of data.

The migration creates the role **without a password** (nothing secret in git). Set it out of band, as the owner/admin role:
```sql
ALTER ROLE dispatchly_api PASSWORD '<secret from the host secret store>';
```
- **Hosted (Neon / any host):** run that statement once per branch/environment in the SQL editor or `psql` as the owner, then put
  `postgresql://dispatchly_api:<secret>@<host>/<db>?sslmode=require` in the API host's `DATABASE_URL` secret. Migrations keep using the
  owner URL (`DIRECT_URL`). Never commit the password; `.env.example` stays placeholder-only.
- **Local dev (docker compose):** the compose user `dispatchly` is a superuser and owns everything.
  ```
  pnpm services:up && pnpm db:migrate:deploy
  docker compose exec postgres psql -U dispatchly -d dispatchly -c "ALTER ROLE dispatchly_api PASSWORD 'dev-only-not-a-secret'"
  # API .env (git-ignored):
  DATABASE_URL=postgresql://dispatchly_api:dev-only-not-a-secret@localhost:5432/dispatchly
  ```
  Seeding and `verify` use the owner URL (`postgresql://dispatchly:dispatchly@localhost:5432/dispatchly`), not the API login.
- Check: `psql "$DATABASE_URL" -c "select current_user"` returns `dispatchly_api`; `select count(*) from companies` fails with
  "permission denied" until `SET ROLE dispatchly_app` (and then returns 0 rows until `app.company_id` is set).

## Before a session exists: company lookups
RLS hides every company until `app.company_id` is set, so these narrow SECURITY DEFINER functions (`search_path` pinned, `EXECUTE`
granted to `dispatchly_app` only, return **only the uuid**) resolve the tenant first. Rate-limit the endpoints that call them.
| Function | Use |
|---|---|
| `app_company_by_slug(slug text) -> uuid` | login: `LoginInput.companySlug` (case-insensitive) |
| `app_company_by_widget_key(key text) -> uuid` | public lead intake: then `runAsSystem(companyId)` |
| `app_login_lookup(companyId, email)` | credential row for one user |
| `app_refresh_token_lookup(tokenHash text)` | company/user/family of a presented refresh token (then `runAsSystem(companyId)` to rotate) |
`NULL` result = unknown. `companies.widgetKey` is a public identifier (`wk_` + 24-64 alphanumerics), not a secret; `NULL` disables intake.

## Conventions added in this round
- **Job reference:** `jobs.reference` (`JOB-000123`) is generated by a BEFORE INSERT trigger from a per-company counter row in
  `company_counters` (SECURITY DEFINER, RLS on with no policy and no grant: the app role cannot touch it). **Do not supply it**
  (a non-empty value raises); omit the field in `create`. It is immutable. Counter increments roll back with the transaction, so
  there are no gaps from failed inserts; concurrent inserts for one company serialise on the counter row only.
- **`users.workingHours`:** `NULL` or `{ "mon": [["08:00","12:00"],["13:00","17:00"]], "tue": [...], ... }`. Keys `mon..sun` (a
  missing day = off), each value a list of `["HH:MM","HH:MM"]` 24h wall-clock intervals in the user's city timezone, start < end,
  sorted, non-overlapping. Enforced by `users_working_hours_shape`. `weeklyHours` = total interval hours.
- **Timeline / notes:** `lead_events` (kind `ASSIGNED|REPLIED|STATUS|NOTE`, `at`, `text`, `actorId` NULL = system) is append-only.
  Inserts must use the lead's own `cityId`, and `actorId = app.user_id` unless the session is ADMIN/SYSTEM. `customer_notes`
  likewise (`authorId`); only the author or ADMIN/SYSTEM edit or delete. Subcontractors have no access to either.
- **`refresh_tokens`:** SYSTEM only. Store the SHA-256 (hex) of the opaque token, never the token.
- **Currency:** only `PHP` (CHECK on `companies`, `quotes`, `invoices`); amounts are centavos; VAT 12% is applied by `computeTotals`.
