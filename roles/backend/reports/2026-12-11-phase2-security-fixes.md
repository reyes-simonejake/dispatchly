# backend: Phase 2 security fixes

**Status:** partial (SEC-18, SEC-19 and the refresh cookie are not built)
**Skills used (in order):** `nestjs-best-practices`, `nestjs-patterns`, `bullmq-specialist`, `stripe-payments` (not needed), `javascript-testing-patterns`, `owasp-security`
**MCPs used:** none (no new library API)
**Branch:** `backend/phase2-security-fixes`
**CI on `main` before starting:** green after #40 and #42 together (run 48595114205: lint, typecheck, unit, build, integration, e2e).

## Findings

| ID | State | What changed |
|---|---|---|
| SEC-16 | fixed | Fingerprint is the address only (IPv6 by /64), also in the per-route limiter. Company ceiling of stored form leads per hour (`INTAKE_COMPANY_MAX_PER_HOUR`, 200) |
| SEC-17 | fixed (API) | Customer routes filter STAFF to their own leads and jobs on top of RLS. `routingExplanation` says "Assigned to you by a manager". Manager entries left out of `routing` and `events`. Merge reason cut from notes for STAFF |
| SEC-21 | reduced | Merge refusal is 403 (tested). Refused create answers `customer_not_added` with no reason, 5 per hour per manager. A refusal is still observable: see open points |
| SEC-22 | fixed | 10 attempts per account and address, 100 per account, 10 wrong 2FA codes per account, per 15 minutes |
| SEC-23 | fixed | Logout cuts access tokens; a login ends after `SESSION_MAX_DAYS` (30) |
| SEC-24 | fixed | `login_failure`, `login_lockout`, `refresh_reuse`, `user_session` (logout) audit rows and log lines; user id or keyed email hash only |
| SEC-25 | fixed | Non-JSON bodies are 415 |
| SEC-26 | fixed (API) | Production refuses to boot without `TRUST_PROXY`; an explicit 0 is accepted with a warning |
| SEC-08 | fixed | Production refuses a superuser, BYPASSRLS or table-owner login, or when it cannot check. The `it.fails` test is now a normal test |
| SEC-18 | **not built** | TOTP enrolment needs a product decision (who enrols, recovery) |
| SEC-19 | **not built** | Export and erase need a decision on how long invoices are kept |

Also fixed (found while testing, on `main` today): `GET /customers/:id` answered 500 for any customer that had been merged into, because the merge note's id is not an RFC uuid.

## Contract changes (agree with frontend)
- `Uuid` accepts any 8-4-4-4-12 hex value (`z.guid()`).
- `InboxLead` and `LeadDetail`: new `matchUnverified` (always sent; optional in the type so client fixtures compile).
- `routingExplanation` for STAFF: automatic explanation or "Assigned to you by a manager".
- New: `POST /leads/:id/verify-match` (ADMIN, CITY_MANAGER) returns `LeadDetail`.
- New: `GET /reference` returns `ReferenceData`; `GET /public/widgets/:widgetKey` returns `WidgetCatalogue`.
- `POST /customers`: 403 code is `customer_not_added`; new 429.
- Any non-JSON body: 415 `unsupported_media_type`.
- `Retry-After` is exposed to browsers.

## Verified
- `pnpm lint`, `typecheck`, `test` (shared 75, api 258, web 26), `build`: pass.
- Integration on PGlite with the repo migrations and Redis 7.2: 152 passed, 2 skipped (need real Postgres).
- The security tests were run before the fixes: 14 failed. They pass now.
- Built API started: production with the owner login refuses; in development a form post gets 415 and readiness is 200.

## How to run
`pnpm services:up && pnpm db:migrate:deploy && pnpm db:api-role:local`, then `pnpm --filter @dispatchly/api dev`. Tests: `pnpm test` and `pnpm test:integration` (owner `DATABASE_URL`, `REDIS_URL`).

## Needs from other roles
- db: none for this PR. Optional: (1) the merge note still stores the reason where STAFF can read it with SQL (the API hides it); (2) a function that tells whether a refresh family is live would let logout end one device's access token instead of all.
- frontend, qa, devops: see handoffs.

## Risks / open questions
- SEC-21: success and refusal still differ, so a manager can learn that a number cannot be added. Removing that needs per-city contact uniqueness or an admin approval queue (product and db).
- Logout ends the user's other access tokens too; those devices get one `session_stale` and refresh.
- All limiters are per process. More than one API instance needs a shared store (Redis).
- The company ceiling means a distributed spammer can close one company's form for up to an hour. A CAPTCHA before public launch is still advised.
- No staff action writes a message today. A future one must write as SYSTEM (the database refuses STAFF).
- Product decisions needed: SEC-18 enrolment, SEC-19 invoice retention.
- Not done from the frontend list: HttpOnly refresh cookie (needs CSRF design and a web change), lead status change, reply, manual add, tags, notifications, live push.
