# qa: Phase 4b payment screens (#114, #118, #119 on `main` at 434bde8)
**Status:** done. Verdict: FIX FIRST for P4B-S1 and P4B-S2. No case moved money wrongly or showed an amount that differed from the data.
**Skills used (in order):** vitest, javascript-testing-patterns, playwright-best-practices, typescript-e2e-testing, web-design-guidelines (all loaded at the start of the task).
**MCPs used:** none (Playwright and Context7 failed to connect). Exploration was done with throwaway Playwright scripts, not committed.
**Files changed:**
- `e2e/tests/payments.spec.ts` (new, 33 tests), `e2e/real/payments.spec.ts` (new, 11 tests), `e2e/fixtures/payments-real.ts` (new)
- `e2e/tests/a11y.spec.ts` (Payments and Check the books added: 4 tests), `e2e/README.md`
- `apps/web/src/lib/money-input.test.ts` (new, 1 test and 1 expected fail)
- this report, two handoffs, and the answered frontend handoff moved to `handoffs/done/`

## Verified (2026-12-25)
Local, on a shared machine whose load average ran from about 3 to 600. Own Postgres 16 and Redis 7 containers, removed afterwards; API logged in as `dispatchly_api`.

| Run | Result |
|---|---|
| `pnpm e2e` (mock), 2 workers | 256 of 256 (includes 8 expected failures for the defects below) |
| New mock specs and the a11y file, `--repeat-each=3` | 141 of 141 |
| Full real-API project, fresh seed, last run | 145 passed, 4 skipped, 0 failed |
| `real/payments.spec.ts`, 3 consecutive runs | 11 of 11 each |
| `pnpm test` (unit) | shared 235, API 614, web 112 and 1 expected failure |
| `pnpm typecheck` / `pnpm lint` | 6 of 6 tasks / 0 errors, warnings only in application files |

The counts in the table are from after merging `origin/main` with PR #120 (login clock fix), except the `--repeat-each=3` run, made before it; neither side changed those specs or application code under them.

After that merge, one batch ran while other work on the machine pushed the load average past 400: the full real-API run had one failure (`story.spec.ts:245`, the public form answered 503 instead of 404) and two of three payments repeats stopped at their fifth test (output not kept, so the cause is not confirmed). The same code passed everything once the load fell.

Earlier runs that failed, and why:
- Under heavy load the rate limiter's 150 ms Redis timeout ran out and closed the public routes (`503 rate_limit_unavailable`): one payments run, and `site-window.spec.ts` and `states.spec.ts` in one full run. All passed with less load.
- `reopen.spec.ts` got 429 on a fast full run: my new file made its jobs as the city manager that spec leans on (600 calls a minute per person). It makes them as the owner now. `reopen.spec.ts` can also run out of free past slots when run twice on one database.

## Mock versus real
- **Mock (demo mode):** `tests/payments.spec.ts`: demo step 7 as one story (finished job, invoice, send, pay link, copy, customer pays, Paid, Payments, books Matched); pay link get, show again, copy, blocked copy, cancel; record; list tabs and filters; full, partial, card-waiting and settled refunds; disputes; books totals, piles and dates; open items; owner, city manager, cleaner, partner team; keyboard and focus; axe; 360 px.
- **Real API, no Stripe keys, web and API on different origins:** `real/payments.spec.ts`: CORS preflight with `Idempotency-Key`; cash in parts, replayed key, too much; city scope and role refusals; books against the payments list per invoice and in total for owner and city manager; on screen: 503 wording for pay link, cancel link and card refund with nothing kept, record, cash refunds, books totals, dispute wording with axe, open items.
- Rows the API cannot make without Stripe (open card link, dispute, open items) were written as the database owner.
- The existing `e2e-real` job picks the new file up as it is; no workflow change is needed.

## Defects
| ID | Sev | One line |
|---|---|---|
| P4B-S1 | Medium | Below 1280 px, invoice numbers on Payments, Check the books and open items lead to the list, not the invoice |
| P4B-S2 | Medium | "Keep the payment" while "Sending…" does not stop the refund and nothing says it happened; a second try refunds again |
| P4B-S3 | Low | "Nothing can be paid ... reloaded" is removed with its panel after about 60 ms |
| P4B-S4 | Low | A page past the end: empty list, "981 to 72 of 72 payments" |
| P4B-S5 | Low | Focus drops to `<body>` when a dialog's opener is gone (code reading covers record and cancel link; the test covers refund) |
| P4B-S6 | Low | "Cancel link" on a payment row has a different accessible name (axe, WCAG 2.5.3) |
| P4B-S7 | Low | `1,5` is read as ₱15.00 |
| (question) | Low | The real API accepts money received in year 1 or 1900 (backend handoff, no test) |

Steps and `file:line`: `handoffs/2026-12-25-qa-to-frontend-phase4b-screens.md`, `handoffs/2026-12-25-qa-to-backend-received-date.md`.

## Noticed, not filed
- Check the books counts in UTC days, as the contract says: an invoice sent before 08:00 Manila time falls on the day before the one shown.
- Each date box writes both dates from what was last drawn, so typing into the second box within milliseconds can undo the first. Only automation was fast enough.
- At 360 px, amounts of ₱10M and more touch in the books row columns.
- A deposit row says "Deposit" and not how it was paid.
- "Demo: customer pays" double-clicked at machine speed raises "That link is closed" after the success.

## Not tested
- Real Stripe: a successful pay link, card payment, card refund and webhook (no keys). Card paths ran on the mock only.
- Safari, Firefox, a real phone or screen reader; dark mode for dialogs (dark mode axe covers the two pages).
- `real/redis.spec.ts` (needs a `redis-server` binary).
- The dashboard step of the demo story (not part of step 7).

## Fixed on the way: a test that failed by the hour
CI `integration` failed on this PR in `security-customer-scope.int.test.ts` (`expected 201, got 409`), in code this round had not touched. Its second job starts "about two hours from now", which is outside working hours for part of the day; it passed on `main` at 04:15 UTC and failed at 12:38 UTC, and reproduced locally at 12:45 UTC. The booking now gives a manager override reason. After the change, at the same hour: integration 27 files, 440 passed, 1 expected failure, 1 skipped, 1 todo.

**Contract changes:** none
**Needs from other roles:** frontend: P4B-S1 to S7. backend: the received date question. devops: none.
**Risks / open questions:** `pnpm e2e` has a 15 minute global limit; the suite is now 256 tests.
