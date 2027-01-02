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
| `migrations/20261207001000_rls_role_matrix` | SEC-01/03/04: money tables manager-only (payments ADMIN/SYSTEM write), STAFF and SUBCONTRACTOR limited to assigned jobs, own assignment row, progress-only job updates, tick-only checklist. |
| `migrations/20261207001100_users_secret_columns` | SEC-02: column privileges hide `passwordHash`, `totpSecretEnc`, `rateMinor`; `app_user_rates()`, `app_set_*` setters; user listings limited to shared cities. |
| `migrations/20261207001200_tenant_scoped_fks` | SEC-05: composite `(x, companyId[, cityId])` foreign keys on every tenant link; PAID guard filters by company. |
| `migrations/20261207001300_append_only_audit` | SEC-07: audit actor must be the caller (SYSTEM: NULL); routing decisions cannot be deleted. |
| `migrations/20261207001400_users_sessions_valid_after` | `users.sessionsValidAfter` (readable, not writable by the app role), `app_revoke_sessions()`. |
| `migrations/20261207001500_customer_dedupe` | Phone/email normalised by trigger, partial UNIQUE per company on live customers, merge guard, `app_customer_find_or_create()`. |
| `migrations/20261207001600_customer_first_touch` | First-touch columns on `customers`, copied from the earliest lead by trigger; write-once, earliest wins. |
| `migrations/20261207001700_customer_merge` | `app_merge_customers()`: re-points children, retires the duplicate, audits. |
| `migrations/20261207001800_routing_decision_detail` | `lead_routing_decisions`: kind, ruleVersion, explanation, candidates, previousAssigneeId. |
| `migrations/20261207001900_lead_sla_and_load` | SLA clock starts at arrival (`leads_default_sla`), `slaBreachedAt`, `intakeFingerprint`, open-load index, `app_routing_candidates()`. |
| `migrations/20261207002000_public_lead_intake` | `app_public_lead_intake()`: session-less widget insert (validated, rate limited, deduped). |
| `migrations/20261210000100_system_company_ids` | `app_system_company_ids()`: SYSTEM-only list of company ids (SLA sweeper boot). |
| `migrations/20261210000200_messages` | `messages` sent-messages log: append-only, company + city scoped, kind/channel/status enums, tenant-scoped FKs, RLS by role. |
| `migrations/20261210000300_totp_replay_guard` | `users.totpLastStep` (readable, not writable) and `app_totp_consume_step()`: one-time use of a TOTP step. |
| `migrations/20261211000100_staff_own_records_rls` | SEC-17: STAFF limited to their own leads and jobs and what is tied to them; manager reassignment reasons hidden from STAFF. |
| `migrations/20261211000200_messages_manager_insert` | SEC-27: only ADMIN, SYSTEM, CITY_MANAGER write `messages`. |
| `migrations/20261211000300_customer_merge_scope` | SEC-21/19: non-admin merge refused when rows are in unseen cities; no phone/email copied into the audit row or merge note. |
| `migrations/20261211000400_intake_unverified_match` | SEC-20: `leads.matchUnverified`; double submit needs the same phone; repeat messages kept. |
| `migrations/20261214000100_scheduling_data` | `time_off`, `availability_windows`, `service_areas` (backfilled from `cities.serviceAreaCodes`), `checklist_templates`; `cities.travelBufferMin`, `checklist_items.required`; `app_job_checklist_apply()`, `app_in_service_area()`. |
| `migrations/20261214000200_quote_acceptance` | `quotes.acceptedByName/declinedAt/declineReason`, status-transition + price-freeze trigger, `app_quotes_expire_due()`, `app_company_by_quote_token()`; a booking naming a quote needs it ACCEPTED. |
| `migrations/20261214000300_job_state_machine` | `jobs.cancelledAt/cancelReason`, `jobs_state_machine` trigger (one step at a time, server-stamped times for crew), DONE guard counts required items only, append-only `job_status_events`. |
| `migrations/20261214000400_job_photos` | `job_photos` metadata (no bytes): key bound to company/job/photo id, mime allow-list, 10 MiB cap, 40 per job, crew RLS. |
| `migrations/20261214000500_double_booking_guard` | `btree_gist` exclusion on `job_assignments` (person + time + city travel buffer), append-only `schedule_overrides` + audit row, `app_schedule_check()`, `app_schedule_override()`. |
| `migrations/20261214000600_crew_suggestion` | `addresses.latitude/longitude`, `user_rating_stats`, `app_distance_km()`, `app_crew_suggestion()`. |
| `migrations/20261215000100_photo_pending_expiry` | SEC-33: PENDING photos expire after 1 h (`job_photo_pending_ttl()`): they stop counting toward the 40 cap and cannot be confirmed; per-job lock makes the cap exact; `app_job_photos_expire_pending(limit)` sweeper (soft delete, returns keys); `job_photos_pending_live_idx`. |
| `migrations/20261215000200_booking_lock` | SEC-34: `job_assignments_slot` and `jobs_sync_assignments` take `pg_advisory_xact_lock` per person, so a normal and an overridden booking cannot race. Function bodies only. |
| `migrations/20261215000300_crew_site_window` | SEC-32: crew read a job's address, contact and access notes (STAFF also the customer) only while assigned, from `job_site_lead_time()` (24 h) before the start until `job_site_retention()` (48 h) after DONE or CANCELLED; `app_job_site_windows(ids)` for the API; `jobs_address_live_idx`. |
| `migrations/20261216000100_quote_discount_reason_address` | `quotes.discountReason` (3..500) and `quotes.addressId` (own customer, live, same company and city); both freeze after DRAFT. Expand step. |
| `migrations/20261217000100_quote_discount_reason_required` | Contract step: legacy discounted quotes get `LEGACY_DISCOUNT_REASON` (`quotes_guard` off for that UPDATE only), then CHECK `quotes_discount_reason_required` (discount > 0 needs a reason), validated. |
| `migrations/20261218000100_invoices_payments_refunds` | Phase 4a: enums `PaymentKind/RefundKind/RefundStatus`; invoices (+quoteId, vatRateBps, discountReason, void fields, tax/status/date/void CHECKs, DB-assigned `INV-000123`, one live invoice per job, `invoices_guard` freeze, no DELETE); `invoice_lines` (frozen after DRAFT, RESTRICT, subtotal = sum of lines at COMMIT); `payments` (nullable invoiceId, deposits, guard, paid = sum at COMMIT); new `refunds` and `webhook_events`; RLS split per command, STAFF/SUBCONTRACTOR none, managers read payments only. |
| `migrations/20261219000100_void_pending_payment_guard` | `invoices_guard` refuses VOID while a payment on the invoice is PENDING (`invoice <id> has a pending payment`); `payments_guard` reads the invoice FOR SHARE on attach; new `payments_insert_guard` refuses a payment inserted onto a VOID invoice (FOR SHARE). Closes the void-vs-attach race (race-check scene 3). Function bodies and one trigger only. |
| `migrations/20261219000200_payments_phase4b` | Phase 4b, expand only (DOWN block inside): payments `providerIntentRef`, `providerUrl`, `providerExpiresAt`, `failureCode`, `reference`, `createdById`, `idempotencyKey`, `requestHash`; refunds idempotency columns; Stripe ids globally unique with prefix CHECKs; one open card per invoice; amount/currency freeze once a session is attached; `payment_anomalies` (+ `ReconciliationMismatchKind`, RLS, append-only); `webhook_events` writable only through definer functions (facts, locks and txid stored by `begin`); SECURITY DEFINER functions `app_payment_event_begin/apply`, `app_open_card_payment`, `app_attach_checkout_session`, `app_close_card_payment`, `app_sweep_card_payments`, `app_refunds_unresolved`, `app_flag_stale_refunds`, `app_fail_unresolved_refund`. See `roles/db/reports/2026-12-19-phase4b-payments.md`. |
| `migrations/20261219000300_payments_direct_write_guards` | SEC-51/52 (expand only, DOWN block inside, function bodies only): the app role (`dispatchly_app`/`dispatchly_api`, `current_user` check; definer functions run as the owner) can no longer write card money directly. `payments_insert_guard` refuses any CARD row, provider ref/intent/URL/expiry, or a creator other than the signed-in user; `payments_guard` refuses any update of a CARD row; `refunds_guard` accepts only a PENDING REFUND as oneself with no provider id, lets the app role store the `re_` id once, FAIL a refund that has none, and settle SUCCEEDED only a refund of a non-card payment. `jobs_status_guard`: DONE -> PAID needs a PAID invoice, not any SUCCEEDED payment. A refused write is 42501 `not allowed`. See `roles/db/reports/2026-12-19-phase4b-guards-followup.md`. |
| `migrations/20261225000200_payments_won_dispute_record` | QA-4B-01 (expand only, DOWN note inside): `app_payment_event_apply` also accepts a CHARGEBACK `REFUND_INSERT` as FAILED for `DISPUTE_CLOSED` won, so a close that arrives before its `created` event is recorded and the late `created` changes nothing. One function body. |
| `migrations/20261227000200_schedule_city_scope` | Tightens city scope of schedule checks: `app_schedule_check`, the booking trigger's message and override records carry detail for the caller's cities only; a CITY_MANAGER adds people who work in one of their cities. The double-booking rule is unchanged. Three function bodies and one data step; DOWN block inside. |
| `migrations/20261227000300_insights_access` | Phase 5: campaigns and ad costs are written by ADMIN and SYSTEM only; a CITY_MANAGER reads campaigns (own city and company-wide) and the costs of own-city campaigns; `ad_spends.cityId` is derived from the campaign and follows it when its city changes; impressions and clicks cannot be negative. DOWN block inside. |
| `seed.ts` / `reset.ts` / `db-reset.ts` | Deterministic fictional seed (Philippines, PHP, 12% VAT); guarded reset. |
| `race-check.ts` | Two-session races: SEC-34 double booking, six concurrent invoice inserts, void vs attach, and (4b) duplicate webhook delivery, refund vs refund, link create vs link create, expired re-open vs late completion (needs real Postgres; commits rows; local throwaway DB only). Since 20261219000300 the void scene inserts manual (BANK) payments as the signed-in user and carries deposits with `app_carry_deposits`, the way the API does. |
| `verify.ts` | RLS / constraint / trigger / seed-arithmetic checks (271); every mutation is rolled back. Run it on a freshly seeded database (a second run without a reseed fails the JOB counter check). EXPLAIN checks assert an index scan and no Seq Scan, never a named index (SEC-53). |

`migrations/20261225000100_payments_expired_card_links` (expand only): `app_card_links_past_expiry(now, limit)`, the no-context lister of PENDING card links more than 5 minutes past expiry, for the payment sweeper. No new index (`payments_open_card_idx`).


## Seed dates
`SEED_ANCHOR` sets the seed's "now". Everything moves by whole weeks, so weekdays and the story stay the same.

| Value | "Now" |
|---|---|
| empty (default) | Mon 1 June 2026, 09:00 UTC. CI, the tests and `verify` need this one. |
| `today` | The latest Monday 09:00 UTC that has passed. Use it for a demo database, so "last 30 days" has data. |
| `YYYY-MM-DD` | That Monday. It must be in the past. |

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
Seed login password for every seeded user: `demo-password`. **DEMO ONLY**: the seeded people are invented, share this one password and have no
2FA, so never load the seed into a database with real data or expose it with real admin powers. On a non-local database (only reachable
with `ALLOW_REMOTE_RESET=1`) the ADMIN account gets an unusable hash and cannot sign in, unless `SEED_DEMO_ADMIN_LOGIN=1` is set on purpose.
Quote `publicToken`s are an HMAC under `SEED_TOKEN_SECRET` (>= 16 chars): set it for repeatable tokens, leave it unset for random ones
(a secret committed to a public repo would protect nothing). Everything else in the seed is byte-for-byte repeatable.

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

## Phase 2 functions (leads, routing, customers)
Exact contracts, error codes and examples: `handoffs/2026-12-07-db-to-backend-phase2.md`. All are `EXECUTE` for `dispatchly_app` only.
| Function | Use |
|---|---|
| `app_public_lead_intake(widgetKey, city, service, name, phone, ...)` | website widget: no session needed (call as `dispatchly_app` with no `app.*` settings); returns ids only |
| `app_customer_find_or_create(company, city, name, phone, email)` | atomic dedupe (SECURITY INVOKER: RLS applies); returns the existing customer or a new one |
| `app_merge_customers(survivor, duplicate, reason)` | managers/admins; one transaction; audited |
| `app_routing_candidates(city, service)` | people for this city and service with open-lead load, headroom and last assignment |
| `app_revoke_sessions(userId)` | bump `users.sessionsValidAfter` (self or ADMIN/SYSTEM) |
`NULL` result = unknown. `companies.widgetKey` is a public identifier (`wk_` + 24-64 alphanumerics), not a secret; `NULL` disables intake.

## Phase 3 functions (booking, scheduling, jobs)
Exact signatures and the API error mapping: `handoffs/2026-12-14-db-to-backend-phase3.md`. All are `EXECUTE` for `dispatchly_app` only, with a pinned `search_path`.
| Function | Use |
|---|---|
| `app_schedule_check(user, city, start, end [, excludeJob])` | managers: why this person cannot take the slot (`DOUBLE_BOOKED`, `TIME_OFF`, `OUTSIDE_HOURS`) |
| `app_schedule_override(job, user, start, end, reason)` | ADMIN / CITY_MANAGER: record a reasoned override (audited), then repeat the assignment or reschedule |
| `app_crew_suggestion(city, service, start, end [, address, excludeJob, limit])` | managers: free first, then nearest, then best rated; says why someone is busy; no pay or contact data |
| `app_job_checklist_apply(job)` | copy the service's templates (company-wide + the job's city) into a job that has no checklist |
| `app_in_service_area(city, service, postcode)` | a city with no area rows is unrestricted; a service-specific row narrows that service |
| `app_company_by_quote_token(token)` | company id for a public quote link (before any session) |
| `app_quotes_expire_due()` | SYSTEM sweep: SENT quotes past `validUntil` become EXPIRED |
Double booking: a person's busy window is `[scheduledStart, scheduledEnd + city travelBufferMin)`, kept on `job_assignments.slotStart/slotEnd` by a trigger
(the app cannot write them). A clash raises SQLSTATE `23P01` (HTTP 409). Cancelled jobs hold no slot. Crew cannot create assignments (RLS refuses before any conflict detail is shown).

Photos: the database stores metadata only. Storage keys are `jobs/<companyId>/<jobId>/<photoId>.<ext>`. A signed URL must be for exactly one key, valid at most
5 minutes, and issued only after the caller has read the `job_photos` row under RLS (so crew only get photos of their own jobs, subcontractors never other crews').

Subcontractors: no pricing columns are readable; the only money column they can read is their own `job_assignments.payoutMinor`. `verify.ts` scans for this.

## Follow-ups: company list, sent messages, TOTP
Contracts, error codes and examples: `handoffs/2026-12-10-db-to-backend-followups.md`. All `EXECUTE` for `dispatchly_app` only.
| Function | Use |
|---|---|
| `app_system_company_ids() -> setof uuid` | SYSTEM only (`app.role = 'SYSTEM'`, no company needed): every company id, nothing else. Anyone else gets `42501`. |
| `app_totp_consume_step(userId, step bigint) -> boolean` | the user themself or SYSTEM, inside the session company: `true` once per step, `false` on replay, `22023` when the step is not within 2 steps of now. |
**Messages** (`messages`, SELECT + INSERT only; UPDATE and DELETE are blocked even for the owner). One row per delivery attempt; a retry is a
new row with `attempt + 1`. Read: ADMIN/SYSTEM all, CITY_MANAGER their cities, STAFF/SUBCONTRACTOR only rows addressed to themself. Write:
ADMIN, SYSTEM, CITY_MANAGER in a city they can see, with `actorId = app.user_id` (SYSTEM: NULL); STAFF and SUBCONTRACTOR cannot. Exactly one of
`recipientUserId` / `recipientCustomerId`. EMAIL needs a `subject`, SMS must not have one. FAILED/SKIPPED need `failureReason`; SENT/DELIVERED need
`sentAt`. `dedupeKey` is unique per company (use it for retried jobs). Never put a secret, link with a token or code in `subject` / `body`.
**TOTP key path.** The encrypted secret already reaches the login flow through `app_login_lookup()`. The key lives in the API (AES-256-GCM,
`TOTP_ENCRYPTION_KEY`), never in Postgres. The database only guards replay with `users."totpLastStep"`.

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

## Who can touch what (RLS role matrix, after the security review)
Helpers: `app_is_manager()` = ADMIN, SYSTEM, CITY_MANAGER; `app_is_field()` = STAFF, SUBCONTRACTOR; `app_is_admin()` = ADMIN, SYSTEM.
| Table | Manager | STAFF | SUBCONTRACTOR |
|---|---|---|---|
| `invoices`, `invoice_lines` | read + write, own cities | none | none |
| `payments` | read, own cities; write = ADMIN/SYSTEM only | none | none |
| `jobs` | read + write, own cities | read + progress update on assigned jobs | same as STAFF |
| `job_assignments` (payout) | read + write, own cities | own row only | own row only |
| `checklist_items` | read, edit; add/remove only while the job is `SCHEDULED` | read + tick on assigned jobs (not after DONE) | same as STAFF |
| `leads` | city-scoped | own (`assigneeId`) only; update `status`, `firstContactAt`, `lostReason`; no insert | none |
| `customers` | city-scoped | tied to an own lead or assigned job; update contact details; no insert/delete | none |
| `addresses` | city-scoped | customers of own leads, plus sites of assigned jobs | assigned jobs' sites only |
| `quotes`, `bookings` | city-scoped | of own leads / assigned jobs | none |
| `lead_events`, `lead_routing_decisions` | city-scoped | own leads; manager reassignment entries hidden | none |
| `customer_notes` | city-scoped | tied customers; own notes editable | none |
| `messages` insert | yes | no | no |
| `time_off`, `availability_windows` | read + write, own cities (never your own request) | own rows; request, cancel | same as STAFF |
| `job_photos` | read + write, own cities | assigned jobs: read, add own PENDING while the job is open, confirm own | same as STAFF |
| `job_status_events` | read, own cities (append-only) | assigned jobs, read | same as STAFF |
| `schedule_overrides` | read; ADMIN / CITY_MANAGER insert as themselves | none | none |
| `service_areas`, `checklist_templates` | read own cities; ADMIN writes | none | none |
| `user_rating_stats` | read, shared cities; ADMIN/SYSTEM write | own row | own row |
| `users`, `user_cities`, `user_services` | ADMIN/SYSTEM all; CITY_MANAGER self + users sharing a city | same as manager | self only |
A field role may change a job only in `status, startedAt, completedAt, onSiteMinutes, notes, customerConfirmedAt, updatedAt`, and only
`SCHEDULED/IN_PROGRESS -> IN_PROGRESS/DONE`; it may tick checklist items as itself and change nothing else. The triggers read `app.role`, so
the owner (migrations, seed) is not restricted.

## Users: secret columns (SEC-02)
`dispatchly_app` has column-level SELECT/UPDATE on `users` **without** `passwordHash`, `totpSecretEnc` and `rateMinor` (INSERT is table-wide,
so a create can write them, never read them back). Consequences for application code:
- Never read `users` with an implicit column list. Prisma selects every column unless told otherwise, so use `select`, or a client-level
  `omit: { user: { passwordHash: true, totpSecretEnc: true, rateMinor: true } }`. A new `users` column is unreadable until granted (fail closed;
  `verify.ts` fails if a column other than those three is unreadable).
- Credentials: read only through `app_login_lookup(companyId, email)`; change through `app_set_password_hash(userId, hash)` and
  `app_set_totp_secret(userId, enc)` (caller is the user, or ADMIN/SYSTEM; scoped to the session company).
- Pay rate: read through `SELECT id, "rateMinor" FROM app_user_rates()` (ADMIN/SYSTEM all, a user their own, CITY_MANAGER users sharing a city);
  change through `app_set_user_rate(userId, rate)` (ADMIN/SYSTEM).
- Call them with a tagged `$queryRaw` / `$executeRaw` (parameterised); for the void setters use `$executeRaw`.

## Foreign keys are tenant-scoped (SEC-05)
Every link between tenant tables is `FOREIGN KEY (x, "companyId") REFERENCES parent(id, "companyId")`; ten city-scoped links add `"cityId"`.
A new tenant table must follow the same pattern (`verify.ts` fails on a foreign key between two `companyId` tables that omits `companyId`).
Nullable links use `ON DELETE SET NULL ("x")` (PostgreSQL 15+) so the NOT NULL `companyId` survives; Prisma's diff treats it as `SetNull`.
In `schema.prisma` the relations carry `fields: [x, companyId]`; the SetNull warnings from `prisma validate` are expected.

## Commission and pay runs (Phase 4c, migration `20261226000100_payroll_pay_runs`)

Design: `docs/PAYROLL.md`. Tables `commission_earnings`, `pay_runs`, `pay_statements`, `pay_lines`, `pay_run_warnings`,
`pay_adjustment_keys`. The app role can only read them; the `app_pay_*`, `app_job_payout_set` and `app_my_pay_statements`
functions are the only writers and compute every amount. Approved statements and their lines are frozen for every role.
The function signatures and error codes are in `handoffs/2026-12-26-db-to-backend-phase4c-payroll.md`.
The seed builds its pay history through the same functions (`seed-payroll.ts`).

**Pay facts.** When a job becomes DONE a trigger records what it pays on (`job_pay_facts`, `job_pay_people`): the first time it
was ever DONE (which chooses the rule), its service, the crew with role, lead flag and standard rate, and the city's active
managers. Pay is computed from these, never from live roles, memberships, finish time or service. The app role cannot read or
write them, cannot change the finish time or service of a finished job, cannot change its crew, and can never move an
assignment to another person, job or city.

Each person keeps the role and standard rate first recorded for that job, also across reopens. For the app role a job cannot be
marked as started in the future, a job that was ever finished cannot be deleted, and the DONE and PAID times in the status
history are the database clock. A person named in pay facts cannot be hard-deleted; only the owner's clean-up
(`session_replication_role = replica`) removes facts, together with their job.

**Cut-over.** Jobs already DONE or PAID when the migration runs are listed in `job_pay_cutover`. They get no facts and are
never paid by this system, also not after a reopen: they were settled outside the app. A database seeded before this migration
therefore has no pay to show until it is reseeded.


`migrations/20261227000100_pay_follow_ups` (functions and one trigger, DOWN block inside): SEC-75 to SEC-78. New
`app_job_payouts(job)` (manager read of a job's subcontractors, by the role recorded for the job); only an ADMIN sets the amount of
someone who is now a manager; the app cannot change `jobs.deletedAt` once a job was ever finished; `CREW_CHANGED` only for STAFF and
SUBCONTRACTOR.
