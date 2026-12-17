# security: Phase 3 follow-ups review (PRs #66, #70, #71, #72; re-check of SEC-29 to SEC-37 fixes)

**Status:** done
**Skills used (in order):** `security-review` (diff `5696326..origin/main` for `apps`, `packages`, `prisma`), `owasp-security`, `typescript-react-reviewer` (web parts of #71 and #72)
**MCPs used:** none (no library behaviour was relied on without running it)
**Files changed:** this report, `handoffs/2026-12-17-security-to-backend.md`, `handoffs/2026-12-17-security-to-qa.md`. No application code, tests, migrations or config.
**Scope:** `origin/main` at `c6b8141`. PR #66 (price list, saved addresses, quote service, job reassign, working windows), #70 (db: SEC-32 RLS window), #71 (backend + web: SEC-32 hidden address, 7-day crew list), #72 (web: reopen reason, booking sheet, finish timing). Fixes from #64 and #65 re-checked on `main`.

## How findings were verified

- **Run:** a private `postgres:16-alpine` container on `127.0.0.1:55620` (started and removed by this review; ports 5173, 5199, 5321, 5330 and the shared dev database on 5432 untouched). All migrations on `main` applied, seeded, `dispatchly_api` given a throwaway password.
- **Run:** integration suites `security-phase3`, `phase3-gaps`, `phase3`, `security-staff`, `security-rls`, `rls`: 139 passed, 1 todo. `prisma/verify.ts`: 130 passed, 0 failed (includes the 10 SEC-32 checks). `prisma/race-check.ts` (two real sessions, SEC-34): the second booking is refused with `23P01`. API unit suite: 421 of 421 passed (the first run, under load, showed 3 failures that did not come back in two re-runs; which tests they were was not captured, so this is noted as possible flakiness for qa, not as a finding).
- **Run:** a scratch probe test (the real `AppModule` over HTTP with supertest, on the runtime login `dispatchly_api`) for the new routes and the SEC-32 paths. It lived only in the review worktree and was deleted, not committed.
- **Reading:** everything marked "reading".

**Exposure:** nothing is deployed. No finding is exploitable on a live system today.

## Verdict

No Critical, High or Medium. SEC-32 is closed in Postgres for every path I tried (crew routes, and the STAFF customer routes), and the crew API mirrors the window. The fixes for SEC-29, 30, 31, 35, 36 and 37 hold on `main`. Two Low findings, both about customer site data that STAFF can still get:

| ID | Sev | One line | Proof | Owner |
|---|---|---|---|---|
| SEC-39 | Low | `GET /customers/:id/addresses` (new in #66) gives STAFF the access notes and contact of every address of any customer whose lead they ever held, LOST or years old: the SEC-32 window does not apply to this path | run | backend |
| SEC-40 | Low | The STAFF customer scope in the API (`customerScopeWhere`) has no SEC-32 window: customer, addresses, timeline and notes after a job rely on RLS alone | run (RLS holds) / reading (API gap) | backend |

---

### SEC-39 [Low] Saved-address route hands STAFF gate codes with no time limit (CWE-359, CWE-285, A01:2025)
**Location:** `apps/api/src/customers/customers.controller.ts:81-87` (route open to `STAFF` through the class `@Roles("ADMIN", "CITY_MANAGER", "STAFF")`), `apps/api/src/customers/customers.service.ts:166-178` (selects `contactName`, `accessNotes`, coordinates), `prisma/migrations/20261215000300_crew_site_window/migration.sql` `addresses_staff_read` (lead path: `"customerId" IN app_staff_lead_customer_ids()`, any lead status, no time limit)
**Attack (run):** a lead for the customer, status `LOST`, created 2025-01-01, assigned to staff1. staff1 has no job with this customer. `GET /customers/{id}/addresses` as staff1: 200 with both addresses, `"12 Mabini St"` with `"Gate code 4821"` and `"3 Rizal Ave"` with `"Office key 7730"`. Leads are assigned by routing, so over time a STAFF member collects many such customers. Before #66 there was no API route that gave STAFF address lines or access notes outside the crew route, which #71 now windows. So this route reopens SEC-32 for the lead path: a former or departing staff member can pull home addresses and gate codes of every customer they were ever routed.
**Why it is not needed:** booking is manager-only (`bookings.controller.ts:12`), a STAFF quote needs no address, and the web app does not call this route yet (no use in `apps/web/src`).
**Fix (backend):** make the route manager-only (`@Roles("ADMIN", "CITY_MANAGER")` on the method). If STAFF really need it later, return only `id`, `label`, `line1`, `line2`, `postcode` for STAFF (no `accessNotes`, `contactName` or coordinates) and only while one of their leads for that customer is open. Optional (db, owner decision): limit `app_staff_lead_customer_ids()` to open leads, or to leads changed in the last N days, so the database rule matches.

### SEC-40 [Low] The API does not mirror the SEC-32 window for STAFF customers (CWE-285, A01:2025; defence in depth)
**Location:** `apps/api/src/customers/customers.service.ts:92-100` (`customerScopeWhere`: `jobs: { some: { assignments: { some: { userId } } } }`, any job, any age), used by `list`, `get`, `addresses`, `timeline` and the notes routes
**Evidence:** run: staff2 on a job DONE 60 days ago gets 404 on `GET /customers/:id`, `/addresses` and `/timeline`, and an empty `GET /customers?q=` list. So the data is hidden today. Reading: the API predicate still matches that customer; only the `customers_staff_read` policy (`app_staff_customer_ids()`, windowed by #70) removes it. CLAUDE.md requires authorization in the API and in RLS, and the crew routes already do both (`site-window.ts`, "the API never relies on RLS alone"). A future change that reads customers in a SYSTEM or owner context, or a policy edit, would bring the old exposure back with no second check.
**Fix (backend):** add the window to the job branch of `customerScopeWhere` with the same constants as `site-window.ts` (for example `jobs: { some: { deletedAt: null, assignments: { some: { userId } }, scheduledStart: { lte: now + 24h }, OR: [{ status: { in: ["SCHEDULED", "IN_PROGRESS"] } }, { completedAt: { gt: now - 48h } }, { cancelledAt: { gt: now - 48h } }] } }`), and a unit test that pins it to `SITE_LEAD_HOURS` and `SITE_RETENTION_HOURS`.

---

## SEC-32: closed in both layers (what was checked)

- **Postgres (run):** `verify.ts` SEC-32 block passes on real Postgres: each edge of the window for STAFF and SUBCONTRACTOR, the hidden columns cannot be selected, managers unaffected, unassigned or soft-deleted gives nothing, two jobs at one site, the lead path kept, STAFF may edit a site only inside the window, the two numbers live only in `job_site_lead_time()` and `job_site_retention()`, and the lookup uses indexes. Policies read on the database: `addresses_staff_read`, `addresses_subcontractor_read`, `customers_staff_read`, `customer_notes_*` and `addresses_staff_update` all go through the window. `app_job_site_windows()` is SECURITY INVOKER, so it only returns the caller's jobs, and PUBLIC cannot run it.
- **API, crew routes (run, reading):** the address is loaded separately and shown only if the row came back AND `siteWindow()` says open (`job-mapper.ts:149-153`). A job finished 60 days ago gives `address: null` and no trace of the gate code in the body; more than 24 hours before the start gives null in list and detail; `from` older than 7 days is 422. The response is still parsed through the strict crew schema.
- **API, other paths (run):** STAFF on an old job get 404 on customer, addresses and timeline (see SEC-40 for the missing API mirror). After `POST /jobs/:id/reassign` moves a job inside its window away from staff3, staff3 gets 404 at once on the crew job, the customer and the addresses.
- **Other places that hold site or contact data (reading):** `bookings` has no address text (only `addressId`); `invoices`, `payments` and `quotes` are manager-only or tied to own leads; `messages` are readable only by the recipient and managers; `audit_logs` only by admins and the actor, and no API route reads them.
- **Left as designed (not a finding):** the job itself, its checklist, photos, status history and the job `notes` stay visible to the assigned person after the window. Managers should not put gate codes in job notes; the access note field is the place for them. Worth one line in the manager UI.
- **Web (reading):** the crew screen shows a plain note when `address` is null and re-asks the server at the next window edge (`crew-job-page.tsx`). No query cache persister exists, so a hidden address is not kept on the device beyond the page's memory.

## PR #66: other new routes (what was checked)

- **`GET /price-items` (run):** `@Roles` excludes SUBCONTRACTOR (403), and `price_items_read` RLS excludes external crew as well. STAFF with another city's `cityId` gets 403, a manager of city B gets 403 for city A, and without `cityId` RLS hides another city's items. An invalid `cityId` gets 403 `city_forbidden` from the guard before validation, which fails closed. Prices are integer minor units (`NonNegativeMoney`), VAT-exclusive. STAFF seeing the price list matches SPEC (only subcontractors are barred from pricing).
- **`POST /jobs/:id/reassign` (run):** manager-only (staff 403), another city's manager 404, the target must be eligible crew for the job's city and service (422 otherwise), only the new person goes through `ScheduleGuard` (409 with override), and all of it runs in the request transaction. One audit row per move with `before` and `after` user and lead flag and the override reason (run: one `UPDATE` row, actor = the manager). NUL in the override reason is 400; a 5000-character reason is 400.
- **Quote `service` and `serviceId` (reading, run):** price items are read under RLS, `serviceId` must match every price-list line (422 otherwise), and the booking fallback only derives a service id that is then looked up again as an active service. No money changes: totals still come from server prices.
- **`/reference` working windows (run, reading):** STAFF still see only themselves; managers see people in their cities; subcontractors get 403 on `/reference`. Windows carry only start and end times, no pay or contact data.
- **Input (run):** every new body and query is a strict Zod object. NUL in any body or query is refused by the global pipe (`common/validation.ts`), an extra field is 400.

## Fixes from PR #64 and #65 on `main`

| ID | Holds? | Proof |
|---|---|---|
| SEC-29 | Yes. A second PUT after confirm is refused and the bytes stay the same; the store links the file exclusively; `storage.port.ts` now states the write-once contract for every adapter. | run (`security-phase3.int`), reading |
| SEC-30 | Yes. `%00`, a 101-character token and other odd tokens are a uniform 404; NUL in name, reason and any body or query is 400; Postgres `22021` maps to 400 as a backstop. | run (`security-phase3.int`, probe) |
| SEC-31 | Yes. The filter logs and echoes the route pattern (`safeRequestPath`), and masks long segments when no route matched; a forced 500 on the quote and storage routes logs no token. No other code logs `req.url` or `originalUrl`. | run (unit `security-phase3`, `problem-details`), reading |
| SEC-35 | Yes. Reopen without a reason is 400; with a reason the audit row has it and the old `completedAt` and `onSiteMinutes`. The web dialog (#72) uses the shared `ReopenJobInput` schema. | run (`security-phase3.int`), reading |
| SEC-36 | Yes. 600 expired quotes in one sweep give 600 audit rows. | run (`security-phase3.int`) |
| SEC-37 | Yes. Production with `STORAGE_DRIVER=local` and no opt-in is refused, `STORAGE_SIGNING_SECRET` is required in production, `.data/` is git-ignored at any depth (`git check-ignore` run), and `security.yml` fails if anything under `.data/` or `uploads/` is tracked. The S3 adapter still does not exist (fine until a hosted deploy). | run (unit, `git check-ignore`), reading |
| SEC-33, SEC-34 (not asked, re-run anyway) | Yes. The `verify.ts` photo expiry and booking-lock checks pass; `race-check.ts` on real Postgres refuses the second, normal booking. | run |

## PR #72 and the web parts of #71 (client side)

- No `dangerouslySetInnerHTML`, `innerHTML`, `eval` or `new Function` in `apps/web/src`. All new text (customer name in the reopen dialog, the reason, the site note) is rendered as React text.
- Tokens: still in memory only (`api/client.ts`), nothing new written to storage. `localStorage` and `sessionStorage` are used only by the mock layer (demo data, fictional).
- No new `import.meta.env` reads; no secret reaches the bundle.
- The NUL message in `client.ts` is a fixed string; it does not echo the server text.
- Wrong role: the reopen dialog is shown only from manager views and the API enforces the role anyway. The crew screen gets no price, no other crew and no customer record (strict schema on the server).
- The "Directions" link sends the address to openstreetmap.org only when tapped, with `rel="noreferrer"`. Not a finding.

## Dependencies and secrets

- No dependency change in this range (`package.json` files and the lockfile untouched by #66, #70, #71, #72).
- No key, token or password in the diff; the only secrets used in this review were throwaway local ones and are not in the repo.
- Payments: no code in this range. GDPR export and erase (SEC-19) are still open; the new address route makes them cover saved addresses too.

## Not verified

- Real Redis and BullMQ were not used (rate limits and the sweep worker); the integration suites used the in-memory fakes.
- No hosted storage adapter exists, so the S3 side of SEC-29 and SEC-37 is contract text only.
- The browser flows of #72 were not run; the web review is reading only.
- The branch `web/crew-tick-race` (client-only change to crew ticks, not merged) was read and has no security effect, but it is not on `main` and is not part of this review.
