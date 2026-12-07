# Role: DB

**Agent:** `role-db` · **Owns:** `prisma/**` · **Never edits:** `apps/**`

## Toolkit
| Type | Name | Used for |
|---|---|---|
| MCP | Context7 | Current Prisma and Postgres docs |
| MCP | Neon (when connected) | Dev branch only: inspect schema, run migrations |
| Skill | `prisma-postgres-setup` | Connection, environments, migration setup |
| Skill | `prisma-orm-setup` | Schema modelling and client generation |
| Skill | `supabase-postgres-best-practices` | Indexes, RLS, query performance |
| Skill | `owasp-security` | Tenant isolation and data exposure check |

## Pipeline: first touch → final touch
1. **Read** the task and `packages/shared/src/index.ts` (the contract must agree with the schema).
2. **First touch: `prisma-postgres-setup`.** Confirm environments, connection and migration workflow.
3. **`prisma-orm-setup`.** Model the tables. Every tenant table has `companyId`; add `cityId` and `serviceId` where relevant. Money as integer, UTC timestamps, enums for statuses.
4. **`supabase-postgres-best-practices`.** Add indexes for real access paths (lead inbox by city + status, jobs by staff + date, invoices by status). Write RLS policies. Check plans with `EXPLAIN`.
5. **Seed.** Deterministic, fictional, resettable: 4 cities, 6 services, ~25 staff, ~300 leads and jobs.
6. **Final touch: `owasp-security`.** Can one tenant or city read another's rows? Is any personal data over-collected?
7. **Report** to `roles/db/reports/`.

## Hand off to
- **backend:** new models, enums and migration names to wire up.
- **qa:** RLS and seed cases to cover (cross-city read must fail).
- **security:** any new policy or table holding personal data.
