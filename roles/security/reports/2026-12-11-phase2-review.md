# security: Phase 2 review (auth, public intake, leads, customers, queue, db follow-ups, CI)

**Status:** done
**Skills used (in order):** `security-review` (`main` has no pending diff, so the files were reviewed directly), `owasp-security`, `typescript-react-reviewer` (client side)
**MCPs used:** none (no new library behaviour was relied on without running it)
**Files changed:** this report and `handoffs/2026-12-11-security-to-{backend,db,devops,qa}.md`. No application code, tests, migrations or config.
**Scope:** `origin/main` at `cc43542`. `backend/phase2-followups` was not reviewed.

## How findings were verified

- **Run:** the real API (`AppModule` + `configureApp`) over HTTP with supertest, against all migrations on `main` applied to PGlite (Postgres 19 WASM) served on `127.0.0.1:55439`. The queue was replaced by a fake. A throwaway probe test drove the requests; it was deleted and is not committed.
- **Run:** existing API tests on the same setup: unit 225 passed; integration 119 passed, 1 expected failure, 1 skipped.
- **Run:** a web build with `VITE_API_URL` set, `pnpm audit`, a pattern grep of the whole git history.
- **Reading:** everything marked "reading".

**Exposure:** the GitHub repo is public, but nothing is deployed (no GitHub deployments, no deploy workflow, `roles/devops/deploy-plan.md` is "plan only"). No finding here is exploitable on a live system today.

## Verdict

No Critical or High. Cross-city and cross-role denial holds on the lead and customer routes. Before a hosted deploy that takes real data, fix SEC-16, SEC-18 and SEC-19, and decide SEC-17.

| ID | Sev | One line | Proof | Owner |
|---|---|---|---|---|
| SEC-16 | Medium | Intake's 5-per-hour limit is bypassed by changing `User-Agent` | run | backend |
| SEC-17 | Medium | STAFF reads other staff's lead notes and manager reassignment reasons through the customer timeline | run | backend (+ db) |
| SEC-18 | Medium | No 2FA for admins: password-only ADMIN login | run | backend (+ frontend) |
| SEC-19 | Medium | GDPR export and delete are not implemented; personal data is copied into append-only rows | run / reading | backend + db |
| SEC-20 | Low | Anonymous submitter can attach a lead to an existing customer, or swallow that customer's next lead | run / reading | db |
| SEC-21 | Low | Company-wide customers let a city manager change another city's rows (merge) and probe for contacts (create) | run | db + backend |
| SEC-22 | Low | Anyone can lock any account, admin included, for 15 minutes | run | backend |
| SEC-23 | Low | Access token keeps working after `/auth/logout`; refresh sessions have no absolute lifetime | run / reading | backend |
| SEC-24 | Low | Failed logins, lockouts, refresh reuse and logout leave no log or audit trace | run / reading | backend |
| SEC-25 | Low | Public intake accepts cross-site HTML form posts | run | backend |
| SEC-26 | Low | A proxy deploy with `TRUST_PROXY=0` puts every visitor in one rate-limit bucket | reading | devops + backend |
| SEC-27 | Low | RLS lets STAFF forge in-app messages to anyone and reserve `dedupeKey`s | run / reading | db |
| SEC-28 | Info | Two high advisories in the Prisma CLI toolchain (`pnpm audit`; `--prod` is clean) | run | devops |

---

### SEC-16 [Medium] Intake rate limit keyed on a client-chosen header (CWE-799, A06:2025)
**Location:** `apps/api/src/intake/fingerprint.ts:8-12`, `apps/api/src/intake/intake.service.ts:49`, `apps/api/src/intake/intake.controller.ts:20`
**Attack (run):** from one address, the 6th post with the same `User-Agent` got 429 as designed. Changing the header got further posts accepted: 8 leads stored in the same minute, over the 5-per-hour database limit. What remains is the in-memory 10 per minute per address, about 14,400 leads a day from one IPv4 address, and far more with IPv6 rotation inside a /64. Each lead creates a customer, queues routing and takes up a person's `leadCapacity`, so real leads escalate unassigned. The widget key is public by design, and the honeypot only stops naive bots.
**Fix (backend):** fingerprint on the address only (HMAC of the IPv4 address or the IPv6 /64), or pass a second IP-only hash to the function and limit on it. Add a per-company hourly ceiling and a CAPTCHA such as Cloudflare Turnstile before a public launch.

### SEC-17 [Medium] Customer routes bypass the staff "own leads only" rule (CWE-639, A01:2025)
**Location:** `apps/api/src/customers/customers.service.ts:132` (timeline), `:93` (detail), `:78` (list), `apps/api/src/customers/customers.controller.ts:32`; compare `apps/api/src/leads/leads.service.ts:25`
**Attack (run):** a STAFF member who does not own a lead gets 404 on `GET /leads/:id`, then 200 on `GET /customers/:id/timeline`, which returned the contact note ("Customer gate code is 4411") and "Moved from ... Reason: <the manager's private reason>". The same session lists every customer of its city with phone and email, and can add notes to any of them (201). SPEC section 3 says Staff sees "own jobs and schedule"; the role covers cleaners as well as coordinators. RLS does not narrow staff either: a STAFF session may update a colleague's lead in SQL (reading).
**Fix:** decide whether staff are coordinators. If not: backend limits STAFF customer reads to customers of their own leads and jobs, and filters timeline lead events to their own leads; db mirrors it in RLS. If so: split a COORDINATOR permission from cleaners.

### SEC-18 [Medium] Admin 2FA is missing (CWE-308, A07:2025)
**Location:** `apps/api/src/auth/auth.service.ts:88-91`
**Attack (run):** an ADMIN signs in with email and password only (200). SPEC line 111 requires 2FA. An account that does have a TOTP secret is refused, so nobody can use a second factor. The `totp_not_supported` answer is only sent after the password matched, so it also confirms a guessed password (reading). The seed disables the demo admin on non-local databases, which limits today's risk.
**Fix (backend):** implement TOTP with `app_totp_consume_step`, require enrolment for ADMIN, and return `invalid_credentials` for a bad or missing code until the second step exists.

### SEC-19 [Medium] GDPR export and delete are not implemented (A06:2025)
**Location:** none in `apps/api/src` or `prisma/migrations`; SPEC line 57; PHASES Phase 2 security task.
**State:** there is no endpoint, function or script that exports or erases a customer. Merging only soft-deletes. Erasure will be harder because contact data is copied into rows that cannot be changed: `prisma/migrations/20261207001700_customer_merge/migration.sql:90` (name, phone and email in a note) and `:94` (phone and email in `audit_logs.before`, confirmed by run). `lead_events` and `messages` are append-only too, and leads keep name, phone, email, message, referrer and `intakeFingerprint`.
**Fix:** db: an erase function (ADMIN only) that anonymises customer, leads, addresses, notes and events, with a narrow exception in the append-only triggers; stop writing phone and email into `audit_logs` (ids are enough). backend: `GET /customers/:id/export` and `DELETE /customers/:id`, ADMIN only, audited.

### SEC-20 [Low] Anonymous contact matching (CWE-345, A06:2025)
**Location:** `prisma/migrations/20261207002000_public_lead_intake/migration.sql:104-110`, `20261207001500_customer_dedupe/migration.sql:125`
**Attack (run):** submitting a victim's email with the attacker's phone attached a second lead, "call my new number", to the victim's customer record. Staff see a known customer and may call the attacker. (Reading): someone who knows a phone number can submit first; the victim's own submission for the same service within 10 minutes is then answered "received" and its message and details are dropped.
**Fix (db):** flag email-only matches whose phone differs ("unverified match") instead of linking silently. On the 10-minute duplicate, append the new message to the lead's timeline instead of discarding it.

### SEC-21 [Low] Cross-city effects of company-wide customers (CWE-639, A01:2025)
**Location:** `prisma/migrations/20261207001700_customer_merge/migration.sql:42`, `:71-83`; `apps/api/src/customers/customers.service.ts:158`
**Attack (run):** a city-B lead can belong to a city-A customer. The city-A manager merged that customer into another and the city-B lead was re-pointed; the response counted it (`leads: 2`). The check covers only the two customers' home cities; quotes, bookings, jobs, invoices and addresses move the same way (reading), with no undo. Separately, `POST /customers` by the city-B manager with a city-A phone returns 403, which tells them the contact is a customer elsewhere.
**Fix:** db: refuse a non-admin merge when any child row is in a city the caller cannot see. backend: treat the oracle as accepted and record it, or rate-limit and audit refused creates.

### SEC-22 [Low] Lockout can be aimed at others (CWE-645, A07:2025)
**Location:** `apps/api/src/auth/auth.service.ts:63-71`
**Attack (run):** 10 wrong passwords for an email, then the right password: 429. Repeating every 15 minutes keeps an admin out. The counters are in memory, so they reset on restart and multiply with instances.
**Fix (backend):** key the hard limit on (account, address) with a higher account-wide ceiling plus delay, and store counters in Redis before running more than one instance.

### SEC-23 [Low] Logout does not end the access token (CWE-613, A07:2025)
**Location:** `apps/api/src/auth/auth.service.ts:136-142`
**Attack (run):** after `POST /auth/logout` (204) the same access token still returned 200 on `GET /leads`; it lives up to 15 minutes. Refresh is correctly refused. Reuse detection and `logout-all` do cut access tokens (reuse confirmed: 401). (Reading): each rotation grants a fresh 7 days, so an active session never ends.
**Fix (backend):** carry the refresh family id in the access token and reject revoked families, or document the 15-minute window as accepted. Add an absolute session lifetime (for example 30 days).

### SEC-24 [Low] Security events are not recorded (CWE-778, A09:2025)
**Location:** `apps/api/src/auth/auth.service.ts:80-93`, `:112`, `:136`, `:170`
**Evidence:** after 10 failed logins, a lockout, a refresh reuse and a logout, `audit_logs` held only 3 `LOGIN` rows (run). Nothing in the auth service logs (reading). Token theft detected by reuse is invisible.
**Fix (backend):** log structured events (user id or a hash of the email, never the password or token) and audit refresh reuse.

### SEC-25 [Low] Intake accepts form-encoded cross-site posts (CWE-352, A02:2025)
**Location:** `apps/api/src/setup-app.ts:21-22`
**Attack (run):** `POST /leads` as `application/x-www-form-urlencoded` with a foreign `Origin` returned 201. A third-party page can make its visitors' browsers submit leads without a preflight, from many addresses. CORS does not stop form posts. Login is unaffected in practice because there are no cookies.
**Fix (backend):** answer 415 for anything but `application/json`.

### SEC-26 [Low] Default proxy setting shares one bucket behind a proxy (CWE-1188, A02:2025)
**Location:** `apps/api/src/config/env.ts:113-115`
**Scenario (reading):** the default `TRUST_PROXY=0` is safe against spoofing (run: a forged `X-Forwarded-For` was ignored). Hosted behind a proxy without setting it, every visitor shares one address: 10 leads a minute and 20 logins a minute for the whole world, so one person can shut both off.
**Fix:** devops sets `TRUST_PROXY=1` and adds a smoke check; backend warns or refuses to boot in production when it is 0 and unconfirmed.

### SEC-27 [Low] `messages` insert policy is wider than needed (CWE-285, A01:2025)
**Location:** `prisma/migrations/20261210000200_messages/migration.sql:126-129`, `:72`, `:77`
**Attack (run):** a STAFF database session inserted an `IN_APP` `SLA_BREACH_ALERT`, status `DELIVERED`, addressed to the ADMIN, with a chosen `dedupeKey`. (Reading): the unique key then makes the real system message with that key fail. No endpoint writes this table yet, so this is defence in depth.
**Fix (db):** restrict inserts to ADMIN, SYSTEM and CITY_MANAGER (have the API write notifications as SYSTEM) before any endpoint uses the table.

### SEC-28 [Info] Toolchain advisories
`pnpm audit`: `effect` <=3.22.0 (GHSA-7589-6fvf-x4pw) and `deepmerge-ts` (GHSA-ggr8-5vv4-36mx), both through `prisma > @prisma/config`. `pnpm audit --prod`: none. Not reachable from requests. devops: pick up the Prisma patch release.

---

## Earlier findings

| ID | State on `main` |
|---|---|
| SEC-01 to SEC-05, SEC-07 | Fixed by migrations `...001000`-`001300`; the RLS integration tests pass |
| SEC-06 | Fixed: `NODE_ENV` required, secret strength checked everywhere |
| SEC-08 | **Still open in code:** no boot check for a superuser or BYPASSRLS login (`db-limits-and-boot.int.test.ts:61` is `it.fails`). CI and `.env.example` use `dispatchly_api` |
| SEC-09, SEC-12 | Fixed (build has no mock layer; CSV guard covers TAB and CR) |
| SEC-10 | Fixed: claims re-checked on every request |
| SEC-11 | Accepted in part: quote tokens are HMAC; the admin demo login is disabled on remote databases; other seeded users keep `demo-password` |
| SEC-13, SEC-15 | Fixed (page cap, single-flight readiness, `TRUST_PROXY`, Postgres 16 aligned). Images are still not digest-pinned |
| SEC-14 | Standing: app role can set `app.role`; raw SQL stays banned by test |

## Areas with no findings (what was checked)

- **IDOR, other city (run):** a city-B manager got 404 on lead get, reassign, contact, and customer get, timeline, note and merge for city A. Reading: reassign targets are limited to active staff and managers of that city and service; subcontractors are excluded by role and RLS.
- **Role guards (run):** STAFF got 403 on reassign and merge.
- **Injection:** every body, query and id has a Zod schema; raw queries are tagged templates with bound parameters; the only unsafe call is the allow-listed `SET LOCAL ROLE`. A SQL-shaped name was stored as text.
- **Body limits and errors (run):** 40 KB body gave 413; malformed JSON gave 400, and the password in it was not logged.
- **Honeypot (run):** same answer, nothing stored.
- **Auth (run):** rotation works; a reused token revokes the family and the access token. The decoy hash uses the same argon2id parameters as the seed (`m=19456,t=2,p=1`). Refresh tokens are 256-bit and stored as HMAC. Reading: JWT algorithm, issuer and audience pinned.
- **Audit coverage (reading):** every authenticated mutation writes a row in the same transaction or rolls back. Public intake records a lead event instead.
- **Queue (reading):** payloads hold ids only, are re-validated by the worker, run as SYSTEM for one company with `companyId` filters, and log ids and counts. Production requires `rediss://`.
- **SECURITY DEFINER (reading):** the new functions pin `search_path`, revoke PUBLIC, and take the company from the session or the widget key.
- **Client (reading, build):** no tokens stored (no login in the web app yet), no secrets or source maps in the bundle, no persona header with a real API URL, `localStorage` holds preferences and demo data only, `tel:`/`mailto:` schemes are fixed, stored `landingPage`/`referrer` are not rendered as links.
- **Secrets and CI (run/reading):** history grep for live-key patterns found nothing; only `.env.example` was ever committed; the Security workflow is green on `main`; actions are SHA-pinned with `contents: read`.

## Not reviewed

- `backend/phase2-followups`.
- Phase 2 web work (public booking form, UTM capture, lead inbox, token storage): not on `main`.
- Real Redis and BullMQ; real Postgres (so `statement_timeout`, concurrent refresh rotation and advisory locks were not exercised under load).
- Hosted configuration (none exists), payments, webhooks and uploads (no code).
- gitleaks was not run locally (not installed); the CI result and a pattern grep were used.

**Needs from other roles:** see the handoffs. qa: one regression test per fixed finding.
**Risks / open questions:** is STAFF a cleaner, a coordinator, or both (SEC-17)?
