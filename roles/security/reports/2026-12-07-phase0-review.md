# security: Phase 0 review (schema, RLS, API foundation, CI) + Phase 1 client-side review
**Status:** done
**Skills used (in order):** `security-review` (the branch has no pending diff against `main`, so the files were reviewed directly), `owasp-security` (Top 10:2025 / ASVS 5.0 checklist), `typescript-react-reviewer` (client side)
**MCPs used:** Context7 (`/panva/jose`: jose does not enforce a minimum HMAC key length; `/nestjs/docs.nestjs.com`: the Express body limit defaults to 100 kb)
**Files changed:** this report and the handoffs `handoffs/2026-12-07-security-to-{db,backend,frontend,devops,qa}.md`. No production code, tests, config or migrations were touched.
**Scope:** `main` at `d773c0f` and PR #15 (`db/api-login-and-php-defaults`, read from the sibling worktree, head `967114f`).

## How findings were verified
- **Run (confirmed):** a throwaway PGlite (Postgres 19, WASM) script applied every migration from PR #15, which includes every migration on `main` unchanged. It inserted two companies, two cities and five users as the owner, then ran each probe as `SET LOCAL ROLE dispatchly_app` with the exact `set_config` calls the API makes, and rolled back after each probe. Probe IDs (P1 to P24) are quoted below. The script is at `/private/tmp/claude-501/s/589896789367/scratchpad/sec/rls-probe.mjs` (scratch, not committed). PR #15 does not change any policy defined in `20260101000200_rls`: its diff adds only policies on its new tables. So the RLS findings below hold on `main` as well.
- **Run (confirmed):** I built the web app into scratch twice, once with default env and once with `VITE_USE_MOCKS=false`, and grepped the output.
- **Run:** the API unit tests on `main`: 8 files, 77 tests, all passing.
- **Read only:** everything marked "Confidence: reading".

## Findings

| ID | Sev | One line | Owner |
|---|---|---|---|
| SEC-01 | High | RLS lets STAFF write money tables (record a SUCCEEDED payment, mark its own job PAID, rewrite invoice totals) and read every crew payout in the city | db |
| SEC-02 | High | `users` RLS + table grant expose `passwordHash`, `totpSecretEnc` and `rateMinor` of every user (admins included) to every internal role, across cities | db |
| SEC-03 | Medium | Subcontractor `UPDATE` on `jobs` is not column-limited: it can repoint its job at another city's address/customer and then read that address | db |
| SEC-04 | Medium | Crew can `DELETE` checklist items, then mark the job DONE: bypasses business rule 3 | db |
| SEC-05 | Medium | Single-column FKs allow cross-tenant / cross-city references; the SECURITY DEFINER PAID guard trusts them | db |
| SEC-06 | Medium | JWT secret strength and `/docs`-off depend on `NODE_ENV === "production"`, which defaults to `development`: fail-open on a mis-set host | backend (+ devops) |
| SEC-07 | Low | Append-only is not enforced against the app role: forged `audit_logs` rows (any `actorId`) and deletable `lead_routing_decisions` | db |
| SEC-08 | Low | Runtime `DATABASE_URL` is the owner/superuser in `.env.example` and CI; with an owner login, `RESET ROLE` escapes RLS | devops (+ backend) |
| SEC-09 | Low | MSW mock layer and the `x-demo-persona` header ship in every build unless explicitly disabled | frontend |
| SEC-10 | Low | Role, city and active state come from the token for up to 15 min; only `/me` re-checks | backend |
| SEC-11 | Low | Seeded quote `publicToken`s are derived from a public string; every seeded user (admins too) shares `demo-password` with no TOTP | db |
| SEC-12 | Low | CSV formula-injection guard misses leading TAB and CR | frontend |
| SEC-13 | Low | `PageQuery.page` is unbounded, and each authenticated request holds one pooled connection for the whole handler | backend |
| SEC-14 | Info | RLS context is set by the app role itself, so SQL injection in the API means a cross-tenant bypass. Keep raw SQL banned | backend |
| SEC-15 | Info | Hardening: CI `postgres:16` vs compose `postgres:19`, images not digest-pinned; `trust proxy 1` hard-coded; job reference reveals company volume | devops / backend |

---

### SEC-01 [High] STAFF is a full back-office role in RLS (CWE-285, A01:2025)
**Location:** `prisma/migrations/20260101000200_rls/migration.sql:73-80` (one `FOR ALL` policy for `customers, leads, lead_routing_decisions, quotes, bookings, invoices, invoice_lines, payments`, gated only by `NOT app_is_crew_external()`), `:85-87` (`jobs_internal`), `:96-98` (`job_assignments_internal`, which includes `payoutMinor`).
**Path:** a STAFF session (a cleaner, per SPEC §3: "own jobs and schedule ... see own earnings") reaches any statement against those tables in their city.
**Attack (confirmed, P4, P23, P3):** a Leeds STAFF member, in one transaction:
- deletes the job's checklist;
- inserts `payments(status='SUCCEEDED', amountMinor=10000)` for their job's invoice;
- updates `jobs.status='PAID'`. The `jobs_status_guard` trigger accepts it.

They can also run `UPDATE invoices SET "subtotalMinor"=1, "totalMinor"=1` (P23), and they read every crew member's `payoutMinor` on the job (P3). That breaks SPEC rules 3 and 6 and the payroll visibility rule in the database layer, which SPEC §3 makes the second line of defence.
**Reachability today:** none. The API serves only `/me`. This blocks every Phase 2+ endpoint that writes these tables, because RLS is meant to catch an endpoint that forgets a `@Roles`.
**Fix (db, agree the matrix with backend):** split the "internal" bucket into a role matrix and encode it with helpers (`app_is_manager()` = ADMIN/SYSTEM/CITY_MANAGER):
- `invoices`, `invoice_lines`, `payments`: write only for manager roles. Payment status writes should be SYSTEM (Stripe webhook) plus ADMIN for manual entries. STAFF gets no write and, unless a coordinator persona needs it, no read.
- `job_assignments`: STAFF sees its own rows only (like `job_assignments_own`). Managers see the city.
- `jobs` for STAFF: assigned jobs only, plus a column-limited update like the crew path (see SEC-03).
- `leads`, `quotes`, `customers`, `bookings`: decide whether "coordinator" is STAFF or a new role. If STAFF keeps lead/quote access, keep it, but not money tables.

**Confidence:** Confirmed (run).

### SEC-02 [High] Credential and pay columns readable company-wide (CWE-200, CWE-522, A01:2025 / A04:2025)
**Location:** `prisma/migrations/20260101000200_rls/migration.sql:65` (`GRANT SELECT ... ON ALL TABLES`, so every column), `:163-164` (`users_read`: `NOT app_is_crew_external() OR id = self`, with no city condition), `:169-170` (`user_cities_read`, same).
**Attack (confirmed, P1, P2):** a Leeds STAFF session runs `SELECT email, "passwordHash", "totpSecretEnc", "rateMinor" FROM users` and gets every user in the company, including the ADMIN's argon2 hash and encrypted TOTP secret and the Manchester staff's pay rates. A Leeds CITY_MANAGER lists Manchester staff and their cities (cross-city, SPEC rule 7). With the hash, an offline guessing attack runs at the attacker's pace. If the TOTP encryption key ever leaks with a log or backup, admin 2FA falls too.
**Reachability today:** none (`/me` uses an explicit `select`). Phase 2 `StaffMember` / users endpoints would rely on RLS for this.
**Fix (db):**
1. Column privileges: `REVOKE SELECT ON "users" FROM dispatchly_app; GRANT SELECT (id, "companyId", email, name, phone, role, active, "payType", "leadCapacity", "routingWeight", "insuranceExpiresAt", "idVerifiedAt", "workingHours", "createdAt", "updatedAt", "deletedAt") ON "users" TO dispatchly_app;`. Do the same for `UPDATE`, leaving the credential columns out. Credential reads go only through `app_login_lookup` (already SECURITY DEFINER). Add SECURITY DEFINER setters for the password hash and TOTP secret. The cleaner option is to move `passwordHash` and `totpSecretEnc` to a `user_credentials` table with SYSTEM-only RLS, like `refresh_tokens`.
2. `rateMinor`: readable by ADMIN, the user themself, and managers of a shared city. Use a definer view or a separate pay table.
3. `users_read` for CITY_MANAGER/STAFF: restrict to users who share at least one city (`EXISTS (SELECT 1 FROM user_cities uc WHERE uc."userId" = users.id AND app_city_ok(uc."cityId"))`), plus self. Apply the same rule to `user_cities_read` and `user_services_read`.

**Confidence:** Confirmed (run).

### SEC-03 [Medium] Subcontractor job update has no column limit (CWE-639, A01:2025)
**Location:** `prisma/migrations/20260101000200_rls/migration.sql:91-94` (`jobs_subcontractor_progress`: `WITH CHECK` only requires company + external), `:116-119` (`addresses_subcontractor_read` follows `jobs.addressId`).
**Attack (confirmed, P5):** a Leeds subcontractor runs `UPDATE jobs SET "addressId"=<Manchester address id>, "customerId"=..., "cityId"=<Manchester>` on its assigned job. It then reads `9 Manchester Secret St`. Before the update the same `SELECT` returned 0 rows. It can also move `scheduledStart`, set `deletedAt`, or reassign the job's city. The FK check bypasses RLS, so the update doubles as an existence oracle for any address UUID. This is Medium because the attacker needs the target UUID, which nothing in its view exposes today.
**Fix (db):** a `BEFORE UPDATE` trigger on `jobs`. When `app_is_crew_external()` (and for STAFF once SEC-01 lands), it raises if any column other than `status, "startedAt", "completedAt", "onSiteMinutes", notes, "customerConfirmedAt", "updatedAt"` changed. Also add `AND EXISTS (assignment)` to the `WITH CHECK`. This mirrors `CrewJobUpdateInput` in `packages/shared/src/entities.ts:84-89`, so API and DB agree.
**Confidence:** Confirmed (run).

### SEC-04 [Medium] Checklist can be deleted to satisfy the DONE guard (CWE-841, A06:2025)
**Location:** `prisma/migrations/20260101000200_rls/migration.sql:105-109` (`checklist_subcontractor` is `FOR ALL`), `:102-104` (`checklist_internal`, STAFF too); guard at `prisma/migrations/20260101000100_invariants/migration.sql:67-90`.
**Attack (confirmed, P6 vs control P6b):** with the checklist intact, `UPDATE jobs SET status='DONE'` is rejected. After `DELETE FROM checklist_items WHERE "jobId"=...` by the same subcontractor, it succeeds. Inserting a pre-ticked item works too. Rule 3 ("cannot be DONE without its checklist complete") is defeated by the people it constrains.
**Fix (db):** crew get `FOR SELECT` and `FOR UPDATE` only, limited to `done`, `doneAt` and `doneById` by a trigger, and `doneById` must equal `app_user_id()`. `INSERT` and `DELETE` on checklist items go to managers only, and only while the job is `SCHEDULED`.
**Confidence:** Confirmed (run).

### SEC-05 [Medium] FKs are not tenant-scoped (CWE-284, A01:2025)
**Location:** `prisma/migrations/20260101000000_init/migration.sql`. Every FK is single-column, e.g. `:771` (`jobs.customerId`), `:774` (`jobs.addressId`), `:807` (`invoices.jobId`), `:828` (`payments.invoiceId`), `:789` (`job_assignments.userId`). PR #15: `20261207000700_refresh_tokens/migration.sql:29` (`refresh_tokens.userId`). PR #15's `companies.defaultCityId` already does this right with a composite FK.
**Attack (confirmed, P7):** an ADMIN of company A inserts a job in A whose `customerId`/`addressId` are company B's rows, and it succeeds. FK checks ignore RLS, so any write path that takes an id from input becomes an existence oracle across tenants. Worse, `jobs_status_guard` is SECURITY DEFINER and looks for `invoices.jobId = NEW.id` in any company. Company B can therefore create an invoice plus SUCCEEDED payment pointing at company A's job id, and A's job can then be marked PAID without a real payment. Within one company, the same gap lets a Leeds row reference a Manchester customer.
**Fix (db):** add `UNIQUE (id, "companyId")` where missing and make tenant FKs composite (`("customerId","companyId") REFERENCES customers(id,"companyId")`, and so on), as `defaultCityId` does. For city-scoped children, add `cityId` consistency (composite `(id, companyId, cityId)` or a trigger). In `jobs_status_guard`, also filter `i."companyId" = NEW."companyId"`.
**Confidence:** Confirmed (run) for the insert. The PAID-guard path is from reading.

### SEC-06 [Medium] Production detection is fail-open (CWE-1188, A02:2025 / A07:2025)
**Location:** `apps/api/src/config/env.ts:15` (`NODE_ENV ... .default("development")`), `:41` (`JWT_ACCESS_SECRET: z.string().min(8)`), `:52-62` (the strength check and the OpenAPI default only apply when `NODE_ENV === "production"`); `.env.example:16,21` (`NODE_ENV=development`, `JWT_ACCESS_SECRET=change-me`).
**Attack:** a host deployed without `NODE_ENV` (or with the example values copied) boots happily with the 9-character `change-me`. jose does not enforce HMAC key length (Context7, jose SECURITY.md). Anyone who tries the published placeholder can mint `{"sub":<any uuid>,"cid":<company uuid>,"role":"ADMIN","cities":[]}` with matching `iss`/`aud` (public defaults `dispatchly-api`/`dispatchly-web`). The forged token is accepted by `JwtAuthGuard`, and RLS then runs as ADMIN of that company. Company UUIDs are not secret once any user has seen a token. The same omission serves Swagger UI and `/docs/openapi.json` publicly.
**Fix (backend):** enforce `min(32)` and the placeholder deny-list in every environment (tests already sign their own tokens and can use a long test key). Make `NODE_ENV` required with no default, or refuse to start when `PORT` is bound publicly and `NODE_ENV` is missing. Default `OPENAPI_ENABLED` to false unless explicitly `true`. Optionally pin a minimum entropy by requiring base64 of 32 or more bytes.
**Fix (devops):** set `NODE_ENV=production` and generated secrets in the host config, and add a post-deploy smoke check that `/docs` returns 404 in production.
**Confidence:** reading (straightforward control flow; `loadConfig` early-returns before the check).

### SEC-07 [Low] Append-only logs are not append-only for the app role (CWE-117/CWE-778, A09:2025)
**Location:** `prisma/migrations/20260101000200_rls/migration.sql:181-182` (`audit_insert` checks company only), `prisma/migrations/20260101000100_invariants/migration.sql:99-100` (routing decisions: only `UPDATE` is blocked; `DELETE` is granted and allowed by the `FOR ALL` policy).
**Attack (confirmed, P8b, P9):** a STAFF session inserts an `audit_logs` row with `actorId = <admin id>, action='OVERRIDE', reason='forged'`. Only the `RETURNING` form fails, because of the SELECT policy. The same STAFF session deletes the city's `lead_routing_decisions`, which defeats rule 2 (explainable routing). `AuditService` always writes the real actor (`apps/api/src/db/audit.service.ts:30-41`), so this needs a code path that bypasses it. Low.
**Fix (db):** `audit_insert WITH CHECK ("companyId" = app_company_id() AND ("actorId" = app_user_id() OR (app_role() = 'SYSTEM' AND "actorId" IS NULL)))`. For `lead_routing_decisions`: `REVOKE DELETE` from the app role and extend the trigger to `BEFORE UPDATE OR DELETE`. Consider a statement-level `TRUNCATE` guard on both.
**Confidence:** Confirmed (run).

### SEC-08 [Low] The runtime connection is the owner/superuser (CWE-250, A02:2025)
**Location:** `.env.example:8` (`DATABASE_URL=postgresql://dispatchly:dispatchly@...`, the compose superuser), `.github/workflows/ci.yml:120`, `apps/api/src/config/env.ts:17` (comment says "log in as dispatchly_app", which is `NOLOGIN`).
**Scenario (confirmed, P22, with a superuser session):** after `SET LOCAL ROLE dispatchly_app`, a `RESET ROLE` returns `current_user = postgres`, i.e. no RLS. Any SQL injection or future misuse of `$executeRawUnsafe` would then escape every policy. PR #15's `dispatchly_api` (NOINHERIT, no rights until `SET ROLE`) fixes this when it is actually used.
**Fix:**
- devops: after PR #15 merges, point `.env.example`'s `DATABASE_URL` at `dispatchly_api` (keep `DIRECT_URL` as owner) and do the same in hosted secrets. Optionally give the CI integration job its own `dispatchly_api` URL, so tests exercise the real login.
- backend: at boot in production, run `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = session_user` and refuse to start if either is true or `session_user` owns tables. Fix the stale comment.

**Confidence:** Confirmed (run) for the pivot. The config is from reading.

### SEC-09 [Low] Demo mock layer and persona header ship by default (CWE-1188, A02:2025)
**Location:** `apps/web/src/main.tsx:10` (mocks start unless `VITE_USE_MOCKS === "false"`), `apps/web/src/api/client.ts:53-54` (`x-demo-persona` / `x-mock-scenario` always sent), `apps/web/public/mockServiceWorker.js`.
**Evidence (confirmed, build):**
- Default build: the bundle contains `setupWorker` (`assets/browser-*.js`) and `x-demo-persona`, and ships `mockServiceWorker.js`.
- With `VITE_USE_MOCKS=false`: MSW code is dropped, but `mockServiceWorker.js` still ships and `x-demo-persona` is still sent to the real API.
- No secrets and no `VITE_*` values other than the API URL are in either bundle.

**Scenario:** a preview or production deploy that forgets the variable serves a persona-switching app that looks authenticated (a user can "become" an admin from a menu). Against the real API, the extra header fails CORS preflight (`apps/api/src/setup-app.ts:32` allows only `Authorization, Content-Type`). That invites someone to "fix" CORS by allowing it, one step from trusting it. No real data is exposed today, so this is Low.
**Fix (frontend):** opt in, don't opt out. Start MSW only when `import.meta.env.VITE_DEMO_MODE === "true"`, and refuse (throw) if `VITE_DEMO_MODE` is true while `VITE_API_URL` points at a real API. Send the persona/scenario headers only in demo mode. Keep `mockServiceWorker.js` out of non-demo builds (move it out of `public/` and copy it only in demo mode). Show a persistent "Demo data" badge in demo mode.
**Fix (backend):** never read `x-demo-persona` (it does not today). Add a test that it is ignored.
**Confidence:** Confirmed (build).

### SEC-10 [Low] Stale authorization for up to one token lifetime (CWE-613, A07:2025)
**Location:** `apps/api/src/auth/access-token.service.ts:42-62`, `apps/api/src/db/tenant-transaction.interceptor.ts:21` (context from claims), `apps/api/src/auth/me.controller.ts:25` (the only re-check).
**Scenario:** an admin demotes or deactivates a city manager, or removes a city. For up to `JWT_ACCESS_TTL_SECONDS` (900 s, max 3600) every endpoint except `/me` still runs RLS with the old role and cities. This is a known and documented gap.
**Fix (backend, Phase 2):** keep the TTL at 15 min or less (lower the max to 900). Add `users.sessionsValidAfter`, or a `tokenVersion` claim checked once per request inside the existing transaction (one indexed read). On deactivate, role change or city change, bump it and revoke refresh families. Refresh must re-read role, active and `user_cities`.
**Confidence:** reading.

### SEC-11 [Low] Predictable seeded capabilities and shared demo credentials (CWE-330, CWE-1392)
**Location:** `prisma/seed.ts:38-41` / PR #15 `:43-46` (`uid()` = SHA-1 of `dispatchly-seed:<kind>:<n>`), `prisma/seed.ts:316` / PR #15 `:368` (`publicToken: uid("quote-token", n)`), PR #15 `prisma/seed.ts:92-94` (one argon2 hash for "demo-password" on every user, admins included, no TOTP).
**Scenario:** once the customer quote page ships (Phase 3), anyone who reads the public repo can compute every seeded quote's `publicToken` and open or accept those quotes on the public demo. Every role, admin included, is reachable with a documented password. The data is fictional, which keeps this Low, but it trains the wrong pattern and the demo is public.
**Fix (db):** generate `publicToken` with `randomBytes(32).toString("base64url")` even in the seed (determinism is not needed for capabilities), or derive it with an HMAC keyed by an env secret. For the public demo, decide with devops: nightly reseed, demo-only accounts that cannot change company settings or users, and a TOTP-enrolled admin.
**Confidence:** reading.

### SEC-12 [Low] CSV injection guard incomplete (CWE-1236, A05:2025)
**Location:** `apps/web/src/lib/csv.ts:6` (`/^[=+\-@]/`).
**Scenario:** a lead name submitted from the public form as `"\t=HYPERLINK(...)"` or `"\r=cmd|..."` is exported unprefixed. Some spreadsheet apps strip the leading control character and evaluate the formula.
**Fix (frontend):** use `/^[=+\-@\t\r]/` (OWASP CSV Injection list), and keep quoting. When the export moves server-side (SPEC "CSV export on every table"), the API must apply the same rule. Put the function in `packages/shared` so both use it.
**Confidence:** reading.

### SEC-13 [Low] Cheap ways to tie up the DB pool (CWE-400, A06:2025)
**Location:** `packages/shared/src/common.ts:37` (`page` has no max, so `OFFSET` grows without bound), `apps/api/src/db/tenant-transaction.interceptor.ts:21` (one connection held for the whole handler), `apps/api/src/health/health.controller.ts:27-31` (`/health/ready` is public and opens a transaction per call).
**Scenario:** one authenticated user, or anyone for `/health/ready`, fires concurrent requests (deep `page=` values or the readiness probe) and exhausts Prisma's pool. Other tenants then wait `maxWait` (5 s) and get 503. This is availability only.
**Fix (backend, Phase 2):** cap `page` (e.g. `max(10_000)`) or move lists to keyset pagination. Rate-limit per user and per IP (the planned throttler), with `/health/ready` limited or cached for 1 to 2 s. Keep the BullMQ rule for slow I/O.
**Confidence:** reading.

### SEC-14 [Info] RLS does not defend against SQL injection in the API
**Evidence (P15):** the app role can call `set_config('app.role','SYSTEM',true)` itself, after which it sees every row of the company. That is inherent to GUC-based RLS and is acceptable only while there is no raw SQL built from input. Today the only `$executeRawUnsafe` is `setLocalRoleSql` with an allow-listed name (`apps/api/src/db/session-context.ts:70-73`). **Recommendation (backend):** add an oxlint/grep CI rule that fails on `$queryRawUnsafe`/`$executeRawUnsafe` outside `session-context.ts`/`db-context.service.ts`.

### SEC-15 [Info] Hardening, not vulnerabilities
- CI integration uses `postgres:16-alpine` (`.github/workflows/ci.yml:97`) while compose uses `postgres:19-alpine`. Align them so RLS behaviour is tested on the deployed major version. Pin images by digest (devops).
- `express.set("trust proxy", 1)` is hard-coded (`apps/api/src/setup-app.ts:16`). If the API is ever reached without exactly one proxy, `req.ip` is client-controlled, which would weaken the Phase 2 IP rate limit. Make it a config value (backend).
- `jobs.reference` (`JOB-000123`) shows a subcontractor how many jobs the company has created (P16). Accepted; noted only.
- `apps/web/index.html` has an inline theme script. When a CSP is added on the web host, allow it by hash, not `'unsafe-inline'` (frontend).

---

## Areas with no findings (what was checked)

**PR #15 (db), new objects:**
- `dispatchly_api` is `LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS`, a member of `dispatchly_app` only, and gets no table rights before `SET ROLE` (P17; `verify.ts` covers it).
- All four lookup functions are `SECURITY DEFINER` with `search_path = public, pg_temp`, `EXECUTE` revoked from PUBLIC and granted only to `dispatchly_app` (P18).
- `app_company_by_slug` and `app_company_by_widget_key` return only a uuid. Slug enumeration (P13) is expected, since slugs and widget keys are public by design. The endpoints must be rate-limited, as the README says.
- `app_refresh_token_lookup` needs the exact hash of a high-entropy token, so there is no practical enumeration or timing oracle. Returning revoked rows is correct for reuse detection.
- `refresh_tokens` is SYSTEM-only (P10) and stores only the hash.
- `company_counters` has RLS with no grant (P10b). A cross-company job insert is rejected and does not move the other company's counter (P24). `ON CONFLICT DO UPDATE` serialises per company.
- `lead_events` and `customer_notes` check actor, city and parent company (P12, `verify.ts`). Unqualified `"leadId"`/`"customerId"` in the policy subqueries do not collide with a parent column.
- No table in `public` lacks RLS (P20). No new migration alters or drops an earlier policy or grant. Schema `public` has no PUBLIC `CREATE` (P19, PG 15+).
- Migrations contain no secret, and the `dispatchly_api` password is set out of band.

**API foundation:**
- JWT verification: `algorithms: ["HS256"]` pinned, `iss`/`aud` checked, `exp`/`iat`/`sub` required, 5 s clock tolerance, claims re-parsed with Zod, and `role` limited to `Role` so `SYSTEM` cannot come from a token.
- The Bearer regex is strict, and expired vs invalid tokens get distinct codes but no detail.
- Deny-by-default: both guards are global, `@Public()` is used only on `/health*`, and unknown routes return 401 before 404.
- `AccessGuard` turns non-string city ids into a deny.
- The session context uses bound params with transaction-local `set_config` and `SET LOCAL ROLE` (with an allow-listed name). There is no DB access without a context, nesting is refused, and the integration test shows no leak across pooled transactions.
- Problem details: generic 5xx, no Prisma or Postgres text in responses or logs, `instance` without the query string.
- Validation: issues capped at 50 and messages at 300 chars. The body limit is the Express default of 100 kb (Context7).
- CORS: an exact-origin allow-list and `credentials: false`. Helmet's strict defaults apply everywhere except `/docs`.
- `/health/ready` returns only up or down.
- Config errors name the variable, never its value.

**CI/CD and repo hygiene:**
- Workflows run with `permissions: contents: read`. Every action is pinned to a full SHA, `persist-credentials: false` is set everywhere, and nothing uses `pull_request_target`.
- `GITHUB_TOKEN` is used only by gitleaks (read). gitleaks scans the full history, and dependency-review fails on high severity.
- Dependabot covers npm, actions and compose. Compose binds to `127.0.0.1` only.
- `.gitignore` covers `.env*` except `.example`, and `.env.example` holds placeholders only. A grep of the whole git history for live-key patterns (`sk_live`, `whsec_…`, AWS, Slack, GitHub tokens, PEM) found nothing.
- `pnpm-workspace.yaml` `allowBuilds` lists only Prisma, esbuild and SWC, with `@scarf/scarf` disabled.

**Client side:**
- No `dangerouslySetInnerHTML` on data: the only use is shadcn `ChartStyle`, fed by static configs in `revenue-chart.tsx:16-20`. No `eval`, `innerHTML` or `window.open`.
- `tel:` and `mailto:` hrefs have a fixed scheme, so `javascript:` cannot be injected. Map links `encodeURIComponent` the address, and both `target="_blank"` links have `rel="noreferrer"`.
- Clipboard writes take only the displayed value.
- No tokens are stored anywhere yet. `localStorage` holds UI preferences, persona/scenario and the mock DB (fictional data, demo only; see the token plan below for the real-data rule).
- The production bundle contains no secrets.

**Not reviewable yet (no code):** login/refresh endpoints, rate limiting and lockout, argon2 parameters at login, 2FA enforcement, payments and webhooks, uploads, GDPR export and delete. These are gated by the Phase 2+ security tasks.

## Token storage plan (Phase 1 deliverable, for frontend + backend)
1. **Access token:** memory only (a module variable inside `api/client.ts`). Never `localStorage` or `sessionStorage`. Send it as `Authorization: Bearer`. On reload, get a new one from refresh.
2. **Refresh token:** opaque, at least 256 bits from a CSPRNG, stored server-side as a SHA-256 hash (PR #15 `refresh_tokens`). Send it as a cookie: `HttpOnly; Secure; SameSite=Strict; Path=/auth`, with a `__Host-` prefix if the API host serves it. Rotate on every use. On reuse of a rotated token, revoke the whole `familyId`. Logout revokes the family and clears the cookie.
3. **Same-site deployment:** browsers block third-party cookies, so serve the API under the same site as the web app (`app.example` and `api.app.example`, or proxy `/api` through the web host). Only `/auth/refresh` and `/auth/logout` need `credentials: true`, with exact-origin CORS.
4. **CSRF on cookie endpoints:** besides `SameSite=Strict`, require a custom header (e.g. `X-Dispatchly-Refresh: 1`, which a cross-site form cannot send) and check `Origin` against the allow-list.
5. **Personal data at rest in the browser:** once the real API is live, nothing server-sourced (customers, leads, phones) goes into `localStorage` or `sessionStorage`. TanStack Query's memory cache only, and do not persist the query cache.
6. **CSP on the web host:** `default-src 'self'; connect-src 'self' <api origin>; script-src 'self' 'sha256-<theme script>'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`.

## Phase 2 auth requirements (backend; not findings, acceptance criteria for the next security gate)
- **Login:** always run an argon2id verify, using a dummy hash when the user or company is unknown, so timing does not reveal accounts. Return one generic error. Rate-limit per IP and per (company, email), with progressive lockout. Enforce TOTP for ADMIN, with step tolerance of ±1 and replay protection (remember the last used step). argon2id parameters at least m=19 MiB, t=2, p=1 (OWASP), matching the seed hash.
- **Refresh:** rotation as in the plan above. Re-read `active`, `role` and `user_cities` on every refresh.
- **Intake:** the public lead intake (`widgetKey`) runs as `runAsSystem(companyId)` and must not accept `cityId`/`serviceId` from another company. Validate them inside the SYSTEM transaction (RLS scopes the lookup). Rate-limit it and add a honeypot.

## Gate verdict
- **PR #15 (db) may merge.** Its new roles, functions, tables and policies are sound, and none weakens the earlier RLS. Its only related items (SEC-05 for `refresh_tokens.userId`, SEC-11 for seed tokens) are Low/Medium and also exist on `main`. They should go into the follow-up db PR, not block this one.
- **API work may proceed on the foundation:** auth guards, the DB context and error handling are sound. Login and refresh may be built now, following the Phase 2 requirements above. **SEC-06 must be fixed before any hosted deploy of the API.**
- **Blocking Highs:** SEC-01 and SEC-02 block any Phase 2+ endpoint that reads or writes `users`, `job_assignments`, `invoices`, `invoice_lines` or `payments`, or that lets STAFF write `jobs`. A db PR fixing them, plus SEC-03 and SEC-04 before the crew/job endpoints (Phase 3), must merge first, with the QA regression tests below.

## Regression tests QA should add (one per finding)
Run them in the API integration suite (`apps/api/test/integration`) against the real migrations, as `dispatchly_app` with the API's session settings:
1. SEC-01: STAFF cannot `INSERT`/`UPDATE` `payments`, `invoices` or `invoice_lines` (expect 42501 or 0 rows), and cannot move a job to PAID. STAFF sees only its own `job_assignments` row. CITY_MANAGER still can.
2. SEC-02: as STAFF and as CITY_MANAGER, `SELECT "passwordHash"` / `"totpSecretEnc"` from `users` fails with permission denied, and `rateMinor` of other users is not readable. A Leeds manager lists no Manchester-only users. `app_login_lookup` still works.
3. SEC-03: a subcontractor `UPDATE jobs SET "addressId"=…` (and `cityId`, `customerId`, `scheduledStart`, `deletedAt`) is rejected, while `status`/`startedAt`/`completedAt`/`notes` still work.
4. SEC-04: a subcontractor cannot `DELETE` or `INSERT` `checklist_items`. After an attempted delete, DONE is still rejected while any item is open.
5. SEC-05: inserting a job, invoice, payment or refresh token that references another company's row fails with 23503. A cross-city reference fails too.
6. SEC-06: `loadConfig` rejects `JWT_ACCESS_SECRET=change-me` and any secret under 32 chars with `NODE_ENV` unset or `development`. `OPENAPI_ENABLED` defaults to false when unset.
7. SEC-07: inserting `audit_logs` with `actorId` ≠ caller fails. `DELETE FROM lead_routing_decisions` fails.
8. SEC-08: a boot check test where a superuser or BYPASSRLS `session_user` makes production startup fail.
9. SEC-09: a web build without `VITE_DEMO_MODE=true` contains no `setupWorker`, no `x-demo-persona` and no `mockServiceWorker.js`. An API request carrying `x-demo-persona` gets the same result as one without it.
10. SEC-10 (Phase 2): after a role change or deactivation, an old access token gets 401 on any route, not only `/me`.
11. SEC-12: `downloadCsv` prefixes cells starting with TAB or CR (unit test on the cell function).
12. SEC-13: `PageQuery` rejects `page` above the cap.

**Needs from other roles:** db (SEC-01 to SEC-05, SEC-07, SEC-11), backend (SEC-06, SEC-08 boot check, SEC-10, SEC-13, SEC-14, `trust proxy`), frontend (SEC-09, SEC-12, token plan, CSP), devops (SEC-06 host config, SEC-08 env, SEC-15 images), qa (regression list). See the handoffs.
**Risks / open questions:**
- Is "coordinator" a STAFF member or a separate role? SEC-01's exact matrix depends on it (product and backend to decide).
- PGlite is Postgres 19 and single-session, so the role-pivot probe (P22) ran as a superuser session. Hosted Neon behaviour with `dispatchly_api` was not run.
