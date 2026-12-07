# db -> backend
**Task:** Phase 2 database contracts for auth cut-off, leads, routing, SLA and customers. Report: `roles/db/reports/2026-12-07-phase2-schema.md`. Branch `db/phase2-auth-and-dedupe` (7 new migrations, `20261207001400` to `20261207002000`, nothing existing edited).
**Why it matters to you:** every function below does the hard, race-sensitive part inside one SQL statement, so the API only has to call it and map the error codes.

## 0. Connection facts that apply to every call
- The API connects as `dispatchly_api` and runs `SET LOCAL ROLE dispatchly_app` in each transaction (unchanged). All functions are `EXECUTE` for `dispatchly_app` only.
- Use tagged `$queryRaw` (parameterised). Cast uuid and timestamptz parameters (`${id}::uuid`). Counts come back as `bigint` from `count(*)`; the functions below return `int` columns.
- Postgres 15 or newer.
- Regenerate the client: `pnpm --filter @dispatchly/db generate`. `Customer.phoneNorm` now has a default (`""`), so `create` may omit it (the database overwrites it anyway); `Customer.emailNorm` is also overwritten.

## 1. Session cut-off: `users."sessionsValidAfter"` (the SEC-10 request)
- Column: `timestamptz(3) NULL`. **Readable by every login role on its own row** (column grant added; `users_read` already lets each role read its own row, so `DbPrincipalValidator` keeps working; verified for ADMIN, SYSTEM, CITY_MANAGER, STAFF, SUBCONTRACTOR). Add `sessionsValidAfter: true` to your `select`. Global `omit` of the three secret columns is unaffected.
- **Not writable by UPDATE** (not in the column UPDATE grant): you cannot move it, and nobody can move it backwards. Bump it only with:
  ```sql
  SELECT app_revoke_sessions();            -- the caller's own sessions ("log out everywhere")
  SELECT app_revoke_sessions($1::uuid);    -- self, or ANY user when the session is ADMIN or SYSTEM
  ```
  Returns the new cut-off (`timestamptz`, millisecond precision, never earlier than the previous value). Errors: `42501` not allowed (not self and not ADMIN/SYSTEM, or no session), `P0002` user not found (also another company's user). Call it in the request transaction, or in `runAsSystem(companyId)` for password reset and refresh-family reuse. It does **not** revoke refresh tokens; do that in `refresh_tokens` as before.
- Comparison: reject when `iat * 1000 < sessionsValidAfter` (ms). `iat` has second resolution, so an access token minted in the same second as the revoke is also rejected. That is fail-closed; a fresh login in the same second as "log out everywhere" may need a second try.
- `app_set_password_hash` is unchanged and does NOT bump the cut-off. Call `app_revoke_sessions` right after it where you want old tokens dead.

## 2. Customers: dedupe, find-or-create, merge
**The rule.** Among customers that are not merged and not soft-deleted, `(companyId, phoneNorm)` is unique and `(companyId, emailNorm)` is unique when set (partial unique indexes `customers_company_phone_live_key`, `customers_company_email_live_key`). Company-wide, not per city. The database computes `phoneNorm`/`emailNorm` from `phone`/`email` in a trigger (do not send them): `0917 123 4567`, `63917...`, `+63 917-123-4567` all become `+639171234567`; email is trimmed and lowercased. A phone with fewer than 7 or more than 15 digits is rejected with `23514` `phone number is not valid`.

**Find or create (use this for every lead intake and manual customer create):**
```sql
SELECT * FROM app_customer_find_or_create(
  $company::uuid, $city::uuid, $name, $phone, $email /* or NULL */, now() /* optional */);
-- columns: "customerId" uuid, "cityId" uuid (the customer's HOME city), "created" boolean,
--          "matchedBy" text ('PHONE' | 'EMAIL' | NULL when created), "otherMatchId" uuid (see below)
```
- Looks up by phone, then by email, else inserts. Returns an existing customer untouched (it never overwrites name, phone or email). Race-proof: two concurrent calls with the same contact give one customer; the loser catches the unique violation and reads the winner back.
- `otherMatchId`: when the phone matched customer A and the email matches a DIFFERENT customer B, A is returned and B is reported here. Show it as "possible duplicate" and offer the merge below.
- SECURITY INVOKER: RLS applies. A CITY_MANAGER whose phone/email belongs to a customer in a city they cannot see gets `42501` `this contact already belongs to a customer outside your access` (no row is created and nothing about the other customer is revealed). Public intake and SYSTEM see the whole company, so they get the match.
- A plain `INSERT INTO customers` (Prisma `create`) with a live duplicate fails with `23505` on one of the two index names; map to 409 and tell the caller to use find-or-create.

**Merge two customers (managers and admins only; one transaction):**
```sql
SELECT app_merge_customers($survivor::uuid, $duplicate::uuid, $reason /* text or NULL */) AS result;
-- jsonb: {"survivorId","duplicateId","leads","quotes","bookings","jobs","invoices","addresses","notes"} = rows moved
```
- Re-points leads, quotes, bookings, jobs, invoices, addresses and customer notes (every UPDATE is filtered by company; notes take the survivor's `cityId` because `customer_notes -> customers` is keyed on `(id, companyId, cityId)`). The duplicate gets `mergedIntoId = survivor` and `deletedAt` set (a CHECK requires both), which frees its phone and email. The survivor gets the duplicate's email if it has none, the union of tags, and the EARLIER first-touch attribution. A note ("Merged duplicate customer ...") is added on the survivor and an `audit_logs` row (`action UPDATE`, `entity customer`, `entityId` = survivor) is written.
- Authorisation (SECURITY DEFINER, explicit): needs a session; role ADMIN, SYSTEM or CITY_MANAGER (STAFF and SUBCONTRACTOR get `42501`); both customers must be in the caller's company and in cities the caller can see (`42501` otherwise; a customer of another company is `P0002 customer not found`). Same id twice, or either already merged or deleted: `22023`.
- No un-merge (a trigger blocks it) and merges are one level deep. `mergedIntoId` is set ONLY by this function.
- Merged rows are soft-deleted: list endpoints must keep filtering `deletedAt IS NULL` (they already should).

## 3. First-touch attribution on the customer
New nullable columns on `customers`: `firstTouchAt`, `firstTouchLeadId`, `firstTouchChannel` (`LeadChannel`), `firstTouchCampaignId`, `firstTouchUtmSource`, `firstTouchUtmMedium`, `firstTouchUtmCampaign`, `firstTouchLandingPage`, `firstTouchReferrer`. **You write nothing**: a trigger copies the attribution of the customer's EARLIEST lead whenever a lead is inserted with a `customerId` or an existing lead is linked to a customer (`UPDATE leads SET customerId`). Later leads never move it; a merge keeps the earlier one. Direct edits fail with `23514` (`first-touch attribution is immutable`). The lead's own attribution stays immutable as before (`leads_attribution_immutable` is untouched). `firstTouchLeadId` points at the lead holding the full detail (gclid, fbclid, utmTerm, utmContent).

## 4. Public website widget: `app_public_lead_intake` (no session, no SYSTEM needed)
The widget has no user. Call this as `dispatchly_app` with **no** `app.*` settings; it resolves the company itself and runs as the table owner, so intake needs no SYSTEM session and no company context.
```sql
SELECT * FROM app_public_lead_intake(
  $widgetKey, $cityId::uuid, $serviceId::uuid, $name, $phone,
  $email /* NULL ok */, $message /* NULL ok */,
  $attribution::jsonb,        -- {"gclid","fbclid","utmSource","utmMedium","utmCampaign","utmTerm","utmContent","landingPage","referrer"}; other keys ignored
  NULL::"LeadChannel",        -- NULL = derived; or pass a channel
  $fingerprint,               -- 64 lowercase hex chars: HMAC-SHA256(secret, ip || user-agent), computed by YOU. NEVER the raw IP. NULL = no rate limit
  5,                          -- max leads per fingerprint per hour (int)
  now());                     -- optional clock, for tests
-- columns: "leadId","companyId","cityId","customerId","customerCreated","leadCreated","slaDueAt","createdAt"  (ids and times only, no contact data)
```
What it does in one transaction: widget key -> company; city and service must be active and belong to that company; validates and caps every field; rate-limits per fingerprint (advisory lock, exact); find-or-create the customer; **double-submit guard** (same customer + same service within 10 minutes returns the existing lead, `leadCreated = false`); derives the channel (gclid -> GOOGLE_ADS, fbclid -> META_ADS, paid google or facebook/instagram/meta utm, `utmMedium=referral` -> REFERRAL, a referrer or `organic` -> ORGANIC, else DIRECT) and matches `campaignId` on `utmCampaign`; inserts the lead (`status NEW`, unassigned, SLA clock started, first touch carried to the customer) and one timeline event (`STATUS`, "Lead received from the website form.", null actor).
Errors: `P0002` unknown or disabled widget key (also `NULL`); `22023` unknown, inactive or other-company city/service (one message, no detail); `23514` bad name, phone, email, message, fingerprint or attribution value; **`P0429` too many submissions** (map to 429). `raw IP` as fingerprint is rejected (`23514`, "64-character").
You still must: rate-limit by IP in the API (the DB limit only counts accepted leads per fingerprint, and the fingerprint is caller-supplied), keep the honeypot, and route the lead afterwards (section 5) as SYSTEM. The returned `slaDueAt` is `createdAt + companies.leadSlaMinutes`.
Why a function and not `runAsSystem`: SYSTEM can read and write everything in the company, so a bug in a public endpoint would hold that power. This function can only insert one lead, one customer and one event, with input checked in the database. (The API can still call `runAsSystem` for everything else; the function is a narrowing, not a lock against a compromised API.)

## 5. Routing: load, log, SLA
**People to rank (cheap, indexed):**
```sql
SELECT * FROM app_routing_candidates($city::uuid, $service::uuid);
-- "userId","name","role","leadCapacity","routingWeight","workingHours"(jsonb),"openLeads","headroom","lastAssignedAt"
```
Everyone active (STAFF, CITY_MANAGER) in that city AND service, **not filtered** by capacity or hours so you can log why someone was skipped. `headroom = leadCapacity - openLeads` (<= 0 is full; `leadCapacity` 0 takes no leads). "Open" = status `NEW, ASSIGNED, CONTACTED, QUOTED`, not deleted. `lastAssignedAt` = last routing decision naming them (round-robin: oldest first, then weight). Run it as SYSTEM so leads in other cities count; a CITY_MANAGER session counts only its own cities' leads and sees only users sharing its cities. To stop two simultaneous leads over-filling one person, take `SELECT pg_advisory_xact_lock(hashtextextended('route:' || $city, 0))` at the start of the routing transaction.
Single-assignee load only: `SELECT count(*) FROM leads WHERE "companyId"=$1 AND "assigneeId"=$2 AND status IN ('NEW','ASSIGNED','CONTACTED','QUOTED') AND "deletedAt" IS NULL` (index-only scan on `leads_open_load_idx`).

**Decision log** (`lead_routing_decisions`, append-only; insert one row per assignment, reassignment or override). New columns:
| Column | Type | Notes |
|---|---|---|
| `kind` | enum `RoutingDecisionKind` | `INITIAL`, `SLA_BREACH`, `MANUAL`, `CAPACITY`, `ESCALATED`; default `INITIAL` |
| `ruleVersion` | int >= 1 | default 1; bump when the rules change |
| `explanation` | text <= 2000 | one sentence for the UI |
| `candidates` | jsonb array | `[{ "userId","name","eligible","selected","reasons":[..],"openLeads","capacity","weight" }]`, at most 200 |
| `previousAssigneeId` | uuid null | who held it before; **required for `SLA_BREACH`** |
Existing columns keep their meaning (`rule` short chain, `detail` free JSON, `reason` free text, `actorId` the human who overrode, `decidedInMs`). CHECKs: `MANUAL` needs `actorId`; `SLA_BREACH` needs `previousAssigneeId`. Violations are `23514` (constraint names `lead_routing_manual_has_actor`, `lead_routing_breach_has_previous`, `lead_routing_candidates_shape`, `lead_routing_rule_version`).

**SLA.** The clock now starts at ARRIVAL: a `BEFORE INSERT` trigger fills `slaDueAt = createdAt + companies.leadSlaMinutes` when you leave it NULL, so a lead nobody could be routed to still becomes overdue. New lead columns: `slaBreachedAt` (stamp it when the sweeper reassigns or escalates; makes a second sweep skip it) and `intakeFingerprint` (set by section 4 only). Sweeper query (uses `leads_sla_open_idx`, plan below in the report):
```sql
SELECT id, "cityId", "assigneeId" FROM leads
 WHERE "slaDueAt" < now() AND "firstContactAt" IS NULL AND status IN ('NEW','ASSIGNED') AND "deletedAt" IS NULL
```
A reassignment moves `slaDueAt` forward (`now() + SLA`), so the lead drops out of the sweep until its new window passes; `slaBreachedAt` records the latest breach for reporting and for "already handled" checks. Reassign = in ONE transaction: insert the `SLA_BREACH` decision (with `previousAssigneeId`), `UPDATE leads SET "assigneeId", "slaDueAt", "slaBreachedAt", status`, insert `lead_events` rows (`STATUS` "SLA breached...", `ASSIGNED`, then a `NOTE` that the manager was notified). `leads.firstContactAt` must not precede `createdAt` (CHECK `leads_first_contact_order`).

## 6. Error code map (new)
| SQLSTATE | Message contains | Suggested HTTP |
|---|---|---|
| `23505` | `customers_company_phone_live_key` / `..._email_live_key` (key columns `phoneNorm`/`emailNorm`) | 409, "customer already exists" |
| `23514` | `phone number is not valid`, `email is not valid`, `name must be`, `message is too long`, `attribution value`, `64-character`, `first-touch attribution is immutable`, `lead_routing_*` | 422 (first-touch: 500, a bug) |
| `22023` | `unknown city or service`, `pick two different customers`, `both customers must be live` | 422 |
| `P0002` | `unknown widget key`, `customer not found`, `user not found` | 404 |
| `P0429` | `too many submissions` | 429 |
| `42501` | `not allowed to merge customers...`, `...outside your cities`, `this contact already belongs to a customer outside your access`, `not allowed to revoke these sessions` | 403 |

## 7. Seed: what the demo story contains (live mode)
`pnpm --filter @dispatchly/db seed` (set `SEED_TOKEN_SECRET`, 16+ chars, for repeatable quote tokens; the seed is then byte-for-byte repeatable, verified by hashing every table across three runs). Company slug `lumbayan-demo`, login password `demo-password` (demo only). The bulk data (300 leads) now has: attribution on every lead (utm, gclid or fbclid, landing page, referrer), a routing decision log with `kind`, `ruleVersion`, `explanation` and `candidates` on every routed lead, about 7 percent breached and reassigned (`SLA_BREACH` with previous assignee, fresh SLA window, `slaBreachedAt`, "SLA breached" timeline event). On top, five fixed stories (names are invented):
1. **Returning customer, matched by phone:** Rhea Imperial (Santa Aurelia). Organic lead 26 days ago (lost, "Price too high"); today a Google Ads lead with the phone typed `0900 003 0001` and the email in capitals. The seed calls `app_customer_find_or_create` and gets `matchedBy = PHONE`, so there is one customer; her first touch stays ORGANIC. The new lead is ASSIGNED with a candidates log.
2. **Overdue and not yet swept:** Dindo Fajardo (Port Marisol), Meta Ads lead, assigned 42 minutes ago, due 27 minutes ago, no contact, `slaBreachedAt` NULL. Run your sweeper on the seed and it must pick exactly this one up.
3. **Breached and reassigned:** Liza Quiambao (San Isidoro), Google brand lead. `INITIAL` decision, `SLA_BREACH` decision (previous assignee, candidates with the first owner excluded), timeline: received, assigned, SLA breached, reassigned, manager notified, first contact by the new owner.
4. **Manual override:** Nena Tolentino (Tanaw Bay), referral lead, moved from one person to another by the city manager with reason "Customer asked for a named cleaner" (`MANUAL`, `actorId` set).
5. **Merged duplicate pair:** Ramil Navarro (Port Marisol), two customer records (two phone numbers), merged with the real `app_merge_customers`: leads, a SENT quote, addresses and a note follow the survivor; the survivor adopted the earlier ORGANIC first touch; the retired record has `mergedIntoId` and `deletedAt`; one audit row and one "Merged duplicate customer" note exist.

## 8. How to retest
```
pnpm --filter @dispatchly/db generate
pnpm --filter @dispatchly/db migrate:deploy      # owner URL; 7 new migrations
SEED_TOKEN_SECRET=<16+ chars> pnpm --filter @dispatchly/db seed && pnpm --filter @dispatchly/db verify     # expect 63 passed, 0 failed
pnpm --filter @dispatchly/api typecheck && pnpm --filter @dispatchly/api test && pnpm --filter @dispatchly/api test:integration
```
`verify` includes a concurrent find-or-create race (six parallel transactions, one customer, one creator). Postgres 16 target, 15 minimum.
