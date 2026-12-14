# Security to qa: regression tests for Phase 3

Details: `roles/security/reports/2026-12-15-phase3-review.md`. Add each with its fix.

1. SEC-29: PUT bytes, confirm, then a second PUT to the same URL is refused and the downloaded bytes are unchanged.
2. SEC-30: `GET` and `POST accept` on `/public/quotes/%00` and on a 101-character token are 404; accept with `name` or decline with `reason` containing `\u0000` is 400, never 500.
3. SEC-31: a forced 5xx on `public/quotes/:token/accept` and on `storage/local/:token` logs no token (unit test on the filter).
4. SEC-32: crew `GET /crew/jobs/:id` for a job finished more than 48 hours ago has no `accessNotes` or contact name; `from` more than 7 days back is 422.
5. SEC-33: 39 announced but unconfirmed photos older than 1 hour do not block a new announce.
6. SEC-34: two concurrent sessions assigning one person to overlapping jobs (one with an override) cannot both commit (real Postgres only).
7. SEC-35: `POST /jobs/:id/reopen` without a reason is 400; with one, the audit row carries it.
8. SEC-36: 600 expired quotes in one sweep produce 600 audit rows.
9. SEC-37: boot with `NODE_ENV=production` and `STORAGE_DRIVER=local` (no opt-in) is refused.

Already true and worth keeping (not all are in `phase3.int.test.ts` yet): another city's manager and another crew member get 404 on every job, photo, quote and booking id; the subcontractor gets 403 on `/jobs`, `/quotes`, `/schedule/*`; a crew response never contains price, payout, customer name, phone, email or another crew member (assert on the serialised body); a strict extra field on any body is 400.

Harness note: PGlite keeps prepared statements across connections, so run integration files one at a time on a fresh database (a second file fails with `42P05`).
