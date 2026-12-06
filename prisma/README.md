# prisma

Owner: **db**. Schema, migrations (incl. RLS), deterministic seed.

| File | What |
|---|---|
| `schema.prisma` | Prisma 6 schema v1. Enums Role / LeadStatus / JobStatus / LeadChannel match `packages/shared`. |
| `migrations/20260101000000_init` | Generated from the schema (`prisma migrate diff --from-empty`). |
| `migrations/20260101000100_invariants` | CHECK constraints (money totals, lead owner + SLA), partial indexes, triggers (attribution immutable, job DONE/PAID guards, append-only logs). |
| `migrations/20260101000200_rls` | Row-level security: tenant + city + role policies, session helper functions, `dispatchly_app` role, login lookup function. |
| `seed.ts` / `reset.ts` / `db-reset.ts` | Deterministic fictional seed; guarded reset. |

## Commands (from repo root)
```
pnpm --filter @dispatchly/db generate
pnpm --filter @dispatchly/db migrate:deploy     # apply migrations (needs DATABASE_URL, owner role)
pnpm --filter @dispatchly/db seed               # resets, then seeds
pnpm --filter @dispatchly/db reset              # empty all tables (local/dev DB only)
pnpm --filter @dispatchly/db reseed
```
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
