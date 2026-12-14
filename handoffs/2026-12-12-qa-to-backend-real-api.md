# qa → backend
**Task:** four defects found running the web app against the real API (main at 5c169cb, mock layer off). Each has a failing-as-expected test.
**Why:** first end-to-end run of Phase 2 with a real browser. Report: `roles/qa/reports/2026-12-12-real-api-smoke.md`. PR #43 was checked too (build of `0c985ca`): it fixes B1 only.

| # | Sev | Defect | Fixed by #43 |
|---|---|---|---|
| B1 | High | `GET /customers/:id` is 500 after a merge | yes |
| B2 | Medium | Routing a lead older than 24.8 days always fails (INT4 overflow) | no |
| B3 | Medium | 429 from the per-device limit has no `Retry-After`; no 429 exposes it to the browser | no |
| B4 | Low | Duplicate timeline lines for a new lead; day shown as `sat 08:00` | no |

**B1 (High).** Repro: as a city manager, `POST /customers/merge` any two customers, then `GET /customers/<survivorId>`. Result: 500, log `ZodError ... path notes.N.id Invalid UUID`. The note the merge writes gets an id with a bad version or variant nibble (random, so about 7 merges in 8 break the record). On screen the customer panel says "We couldn't load the full record". Test: `e2e/real/story.spec.ts` "the merged customer record still opens, however many records were merged into it" (`test.fail`; it merges five duplicates so luck cannot pass it). Against #43 it reports "Expected to fail, but passed", so delete its `test.fail` line when #43 merges. Screenshot: `roles/qa/screenshots/real-api/merged.png`.

**B2 (Medium).** `lead_routing_decisions.decidedInMs` is an INT4 and `routing.service.ts` passes `now - lead.createdAt` (ms). Past 2,147,483,647 ms (24.8 days) Prisma throws `Unable to fit integer value into an INT4`, the sweep logs only `PrismaClientUnknownRequestError` and counts `failed`, and the lead is retried every minute and never routed. Repro: seed, start the API with a worker; `sweep ...: {"checked":13,"assigned":0,"escalated":0,"failed":13}` (the seeded unassigned leads are 193 days old, so the demo inbox shows five New / six Waiting-too-long leads that can never be assigned). It also bites production after any outage over 24.8 days. Fix: clamp in `insertDecision` (`lead-writes.ts:37`); also log `err.message` (no personal data) so the cause is visible. Test: `apps/api/test/unit/routing-decision-int4.test.ts` (`it.fails`; remove `.fails` with the fix).

**B3 (Medium).** `POST /leads` hourly limit (5 per device) answers 429 `Too many submissions. Try again later.` with no `Retry-After`; `/auth/login` and the per-address limit send it (`Retry-After: 60`), but `setup-app.ts` has no `exposedHeaders`, so the browser cannot read any of them (already asked in `handoffs/2026-12-11-frontend-to-backend-phase2.md` item 4). Result: the booking form says "wait about a minute" for a block that lasts up to an hour. Fix: send the real remaining seconds and add `exposedHeaders: ["Retry-After"]`. Test: `e2e/real/states.spec.ts` "the hourly refusal says how long to wait" (`test.fail`).

**B4 (Low).** (a) A web-form lead shows two lines for one event: "Lead received from the website form." plus the generated "Asked about a deep clean through: Google ad" in the lead drawer, and "Lead received" plus "Lead update: Lead received from the website form." on the customer timeline. (b) Routing text reads "...starts first (sat 08:00)" with a lowercase day code; non-technical users need "Saturday 8:00 AM". No test.

**Checked and fine:** another city's manager gets 404 on every lead and customer route including reassign, contact, notes and timeline; a cleaner gets 404 for a lead they do not own, 403 on reassign, and the timeline they get never contains the manager's reason; a partner team gets 403 on `/leads` and `/customers`; anonymous 401; unknown widget key 404; refresh rotation, reuse detection (`refresh_reused`), logout, logout-all and `session_stale` all behave as documented.
**Not checked:** real Postgres (I used PGlite behind the socket server, same migrations and seed), TOTP accounts, the SLA sweep on a lead that really breaches (needs a lead past its SLA created through the form; the seeded ones hit B2).
**Acceptance:** `pnpm --filter @dispatchly/api test` and `pnpm --filter @dispatchly/e2e e2e:real` green after the `test.fail` / `.fails` markers for your items are removed.
**Link:** roles/qa/reports/2026-12-12-real-api-smoke.md
