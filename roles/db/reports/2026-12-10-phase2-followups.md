# db: Phase 2 follow-ups (company list, sent-messages log, TOTP key path)
**Status:** done and verified on PGlite (PostgreSQL 17 WASM), not on a real Postgres server (see Not verified)
**Skills used:** prisma-orm-setup (Prisma 6.19.3 kept; validate, generate, `migrate diff`), supabase-postgres-best-practices (partial indexes, RLS, EXPLAIN), owasp-security (tenant isolation, SECURITY DEFINER review).
**MCPs used:** none (Neon not touched).
**Branch:** `db/phase2-followups` (from `main` at `cab177e`). Source of the requests: `handoffs/2026-12-10-backend-to-db-phase2.md` on `backend/phase2-leads-routing` (not yet on main).
**Files changed:** 3 new migrations, `prisma/schema.prisma`, `prisma/seed.ts`, `prisma/verify.ts`, `prisma/README.md`, this report, `handoffs/2026-12-10-db-to-backend-followups.md`, `handoffs/2026-12-10-db-to-qa-followups.md`. No applied migration edited.

## Migrations
| Migration | What | Reverse |
|---|---|---|
| `20261210000100_system_company_ids` | `app_system_company_ids() -> setof uuid`: SECURITY DEFINER, `search_path = public, pg_temp`, EXECUTE for `dispatchly_app` only, allowed only when `app.role = 'SYSTEM'` (no company needed), returns ids only. | DOWN block |
| `20261210000200_messages` | enums `MessageKind`, `MessageChannel`, `MessageStatus`; table `messages` (append-only, company + city scoped, composite FKs, 10 CHECKs, 8 indexes, 2 RLS policies, 2 triggers). | DOWN block (drops the log: export first) |
| `20261210000300_totp_replay_guard` | `users."totpLastStep" bigint NULL` (SELECT granted, not UPDATE), CHECK > 0, `app_totp_consume_step(uuid, bigint) -> boolean`. | DOWN block |
All three DOWN blocks ran in reverse order; `prisma migrate diff` of the result against `main`'s `schema.prisma` printed `-- This is an empty migration.` The current schema also diffs empty against the fully migrated database.

## Indexes added (messages)
| Index | Serves | Plan (seq scan disabled, 8 seeded rows) |
|---|---|---|
| `messages_companyId_cityId_createdAt_idx (companyId, cityId, createdAt DESC)` | city log newest first | used (verify) |
| `messages_recipientUserId_createdAt_idx` | my notifications | not plan-checked |
| `messages_recipientCustomerId_idx` | customer history, RESTRICT check | not plan-checked |
| `messages_leadId_createdAt_idx`, `_jobId_`, `_invoiceId_` | history of one lead / job / invoice, SET NULL cascade | lead one used (verify) |
| `messages_company_dedupe_key` UNIQUE partial `WHERE dedupeKey IS NOT NULL` | idempotency | used (verify) |
| `messages_failed_idx (companyId, createdAt DESC) WHERE status IN ('FAILED','SKIPPED')` | failed-delivery review | not plan-checked |
Honesty: 8 rows, so I forced the index with `enable_seqscan = off`; no claim about speed at production size.

## Decisions
1. **Company list.** A function, not a widened `companies` policy (a policy would expose names, slugs and widget keys). Not tied to `app.company_id`, because the sweeper has none at boot. Error `42501` for every other role, lower-case `system` and no session. Residual risk: `app.role` is set by the API itself, so this narrows a code path, it does not defend against a compromised API process.
2. **Messages are strictly append-only**, as asked. No status updates: each delivery attempt is a row (`attempt` + 1 for a retry), and delivery receipts are out of scope for the demo. Hard-deleting a lead, job, invoice or actor only clears that link (an UPDATE allowed at trigger depth > 1, i.e. an FK action); the message survives. Recipients are RESTRICT (users and customers are soft-deleted).
3. **Read rule.** ADMIN/SYSTEM all; CITY_MANAGER their cities; STAFF and SUBCONTRACTOR only messages addressed to themself, never customer messages. Write: not SUBCONTRACTOR, actor must be the caller (SYSTEM: NULL).
4. **Privacy.** No full address column; `recipientMasked` only. A tripwire CHECK refuses `password|token|secret|api key` followed by `=` or `:`. It is a tripwire, not a guarantee.
5. **TOTP: supported, key stays in the API.** The encrypted secret already reaches the login flow through `app_login_lookup()` (SECURITY DEFINER, unchanged; the column is unreadable by every app role, checked). A second fetch function would duplicate it, so none was added. Postgres must not hold the key: a dump or branch copy would then carry secret and key together. What the database does add is the replay guard (`totpLastStep` plus `app_totp_consume_step`, one compare-and-set UPDATE, step must be within 2 steps of now so nobody can burn a far-future step; callable by the user themself or SYSTEM, not by an ADMIN for a colleague). I did NOT add a CHECK on the `totpSecretEnc` envelope: existing integration tests store `enc:<name>` and I cannot edit `apps/**`. Backend enforces the format.

## Results
- `prisma validate`, `prisma generate`, `migrate diff` (database to schema): ok, empty.
- `pnpm --filter @dispatchly/db verify`: **77 passed, 0 failed** (63 earlier + 14 new). Before (main's migrations 0..002000, main's seed, new verify): **63 passed, 14 failed**, the 14 being exactly the new checks.
- New checks: SYSTEM lists all ids; ADMIN, CITY_MANAGER, STAFF, SUBCONTRACTOR, no session and lower-case `system` get `42501` and see only their own company through the table; messages table shape and grants; read matrix per role and company; write matrix (actor forgery, wrong city, wrong company, SUBCONTRACTOR); tenant and city scoped FKs (lead, customer, job, invoice, user); 14 CHECK cases; append-only (app role, owner, lead hard-delete clears the link only); dedupe key; EXPLAIN; seed story; `totpLastStep` grants and login lookup; replay guard behaviour and its callers.
- Seed: deterministic. Hashing every table after `seed`, a second `seed` and `reseed` gave identical results (8 message rows, same hash). Counts: 1 company, 4 cities, 6 services, 25 users, 259 customers, 300 leads, 167 quotes, 141 jobs, 119 invoices, 100 payments, 1082 lead events, 37 customer notes, **8 messages**.
- API: `pnpm --filter @dispatchly/api typecheck` ok; `test:integration` against the migrated database: 72 passed, 1 expected fail, 1 skipped (3 files).

## Security notes (owasp-security pass)
- Both new SECURITY DEFINER functions pin `search_path`, revoke PUBLIC and check the caller inside; the company in `app_totp_consume_step` comes from the session, never from an argument. `app_system_company_ids` returns ids only.
- Cross-tenant: every `messages` link is a composite FK (checked by the existing "every tenant FK includes companyId" check, still green). Personal data: body text can contain a customer's name; it is readable only by managers of that city, ADMIN, SYSTEM and the addressed user.
- `totpLastStep` is not secret.

## For backend (details in the handoff)
Wire `app_system_company_ids()` at boot; write `messages` rows (idempotent through `dedupeKey`); implement TOTP verification with an app-held key and call `app_totp_consume_step`; add shared Zod enums for the message contract; regenerate the Prisma client.

## Not done / not verified
- No real Postgres server: PGlite only (single session). True concurrency of `app_totp_consume_step` and the dedupe unique index is argued from the single UPDATE and the index, not observed. CI on Postgres 16 will run `verify` unchanged.
- No delivery-receipt updates, no template or per-city template tables, no `Review` or `PayRun` tables (later phases).
- `app_merge_customers` does not move messages (append-only); readers follow `mergedIntoId`.
- No shared contract for messages (backend owns `packages/shared`); no hosted (Neon) run.
