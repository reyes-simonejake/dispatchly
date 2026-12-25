# frontend: Phase 4b payment screens

**Status:** done. The two API problems of the second pass are fixed on `main` (PR #118); see the third pass, which replaces the second pass's numbers, needs and risks.

**Skills used (in order):** react-patterns, tailwind-v4-shadcn, tanstack-query-best-practices, typescript-react-reviewer, frontend-design, impeccable (its launcher was not run), ui-ux-pro-max, web-design-guidelines, dataviz. All were invoked at the start of the task. They led to: per-action mutation state with keys held across retries, existing tokens and components only, one dark list panel per screen as on invoices, 44 px touch targets, labelled controls, and a books summary made of words and figures rather than a chart.

**MCPs used:** none. context7, playwright and shadcn failed to connect. The repo's own Playwright and axe were used from scripts instead.

**What was built**
- Invoice detail: "Get paid" block with pay link, copy, cancel link, and record payment (owner only).
- `/invoices/payments`: payments list with filters, status tabs, refund and cancel link.
- `/invoices/books`: reconciliation with date range, totals, filters and plain-language flags.
- Tabs linking the three screens. No new side-nav item.
- Mock endpoints built on the shared pure functions, plus a "Demo: customer pays" button that exists in mock builds only.

**Files changed:** `apps/web/src/` only: `api/phase4b.ts`, `api/queries.ts`, `app/router.tsx`, `components/{billing,payments,reconciliation}/`, `components/invoices/invoice-detail.tsx`, `components/common/confirm-dialog.tsx`, `lib/{action-keys,date-range,money-input,payment-words,use-return-focus,invoice-errors}`, `routes/{payments,books,invoices}.tsx`, `mocks/{phase4b,phase4,handlers,fixtures}.ts`, and two test files. One existing fixture behaviour changed: paid jobs no longer all share the same paid-at minute.

## Second pass: finishing against the merged API (2026-12-25)

**Built**
- Refunds in progress come from `PaymentListItem.pendingRefundMinor`: shown as "waiting for the bank", taken off the refund maximum, Refund hidden when nothing is left. The session-only memory is gone. The refund dialog reads the newest row, so its maximum is not an old figure.
- "Check the books" has "Open items to check": plain words and one next step per kind, invoice and customer, city for the owner, 5 a page. The owner marks one handled with a note (`ResolveAnomalyInput`); the 409 and 400 answers have their own words. City managers read only. The list does not depend on the date boxes.
- `CancelPaymentLinkInput` from the contract types the request and is checked by the mock. There was no local copy.
- Mock: `pendingRefundMinor`, the two anomaly routes, and a new storage key so old demo data is re-seeded.

**Skills:** the same set as above was loaded again at the start of this pass; no separate Skill tool calls were made. context7, playwright and shadcn MCPs failed to connect again; no new primitives were needed.

**Verified against mocks** (Playwright scripts, 1440 and 360 px, light and dark)
- axe (WCAG 2.0 to 2.2 AA tags) 0 violations on open items (filled, empty, error, long text, city manager), the resolve dialog (empty, filled, 409), payments with a refund waiting, the refund dialog and a bad date range.
- Keyboard: Enter opens the dialog; Escape returns focus to the button; after handling, focus goes to the section heading.
- A card refund still reads "waiting for the bank" after a reload, and the maximum drops by it.

**Run against the real API** (own Postgres and Redis, repo seed, no Stripe keys, `dispatchly_api` login so RLS applies)
- With the API as merged: reconciliation and open items load; pay link and record payment fail on the CORS preflight.
- The rest ran through a local test proxy that only added `Idempotency-Key` to the preflight answer: record cash 201, cash refund 201 and the row reads part refunded, pay link 503, card refund 503, cancel link 503 (each with its own clear message, nothing changed), resolve 200, 400 and 409, city manager read only and scoped to their city.
- The seed has no anomalies, waiting card link or dispute, so those rows were inserted by hand into the throwaway database. A dispute reads as "waiting for the bank" (handoff).
- Not run for real: a successful pay link, a card payment, a card refund and the webhook (they need Stripe test keys).

**Final checks** (local)
- `pnpm typecheck`: 6 of 6 tasks. `pnpm lint`: 24 warnings in apps/web, none in new files. `pnpm build`: succeeds, with the existing chunk size warning.
- `pnpm test`: web 16 files, 109 of 109; shared 234 of 234. API 612 of 614 under load: two timeouts in `audit-coverage.test.ts`, which passed 3 of 3 alone (API code is untouched).
- e2e `invoices`, `a11y`, `access`, `smoke`, `flows`, `data-modes` (170 tests) on port 5392, on a machine with a load average above 300 at one point: 168 of 170 with 3 workers, 169 of 170 with 2 (a different test), then `data-modes` and `invoices` with 1 worker 84 of 84, which includes all three. No single run was 170 of 170.

**Screenshots** (mock data, all fictional)

![Open items](screenshots/2026-12-25-phase4b-payments/books-1440-light.png)
![Open items, phone, dark](screenshots/2026-12-25-phase4b-payments/books-360-dark.png)
![Mark handled](screenshots/2026-12-25-phase4b-payments/resolve-360-light.png)
![Refund waiting](screenshots/2026-12-25-phase4b-payments/refund-waiting-360-light.png)
![Pay link](screenshots/2026-12-25-phase4b-payments/pay-link-1440-light.png)
![Pay link, phone, dark](screenshots/2026-12-25-phase4b-payments/pay-link-360-dark.png)
![Record payment](screenshots/2026-12-25-phase4b-payments/record-payment-360-light.png)
![Payments](screenshots/2026-12-25-phase4b-payments/payments-1440-light.png)
![Failed cancel](screenshots/2026-12-25-phase4b-payments/cancel-failed-360-light.png)

**Contract changes:** none.

**Needs from other roles**
- backend: allow `Idempotency-Key` in CORS (blocker); report disputes apart from pending refunds. `handoffs/2026-12-25-frontend-to-backend-phase4b-live.md`.
- qa: e2e specs, now also for open items. `handoffs/2026-12-25-frontend-to-qa-phase4b-payments.md`.

**Risks / open questions**
- The demo's disputed payment also reads "waiting for the bank", because the mock mirrors the API.
- The mock does not produce 503 answers on its own.

## Third pass: disputes, and the real API without a proxy (2026-12-25)

**Built** (`origin/main` merged, with #118)
- `pendingDisputeMinor`: the row says "The customer disputed ₱X with their bank", never "refund". Disputed and waiting amounts both come off the refund maximum; a fully disputed payment has no Refund button. The dialog says why the maximum is lower.
- The mock returns both fields, counted by kind. Unit tests cover a fully and a partly disputed payment, and the mock's refusal to refund disputed money.

**Verified against the real API** (own Postgres and Redis, repo seed, no Stripe keys, `dispatchly_api` login, web on another origin, no proxy)
- Record cash 201, cash refund 201. Pay link, card refund and cancel link 503 with their own message. Open items load; resolve 200, 400, 409. City manager: own city, read only.
- One full and one part dispute (rows inserted by hand, the seed has none): wording, hidden Refund, maximum of ₱840.00 on a ₱1,120.00 payment with ₱280.00 disputed.
- At 1440 and 360 px, light and dark: axe 0 violations on the dispute rows and refund dialog, no sideways scroll, focus returns to the Refund button on Escape.
- Still not run for real: a successful pay link, card payment, card refund or webhook (they need Stripe test keys).

**Final checks** (local)
- `pnpm typecheck`: 6 of 6 tasks. `pnpm lint`: 24 warnings in apps/web, none in new files. `pnpm build`: succeeds.
- `pnpm test`: web 111 of 111 (16 files), shared 235 of 235, API 614 of 614.
- e2e `invoices`, `a11y`, `access`, `smoke`, `flows`, `data-modes` with 2 workers: 170 of 170 in one run.

![Disputed payments, phone](screenshots/2026-12-25-phase4b-payments/dispute-row-360-light.png)

**Needs from other roles**
- qa: e2e specs for the new screens. `handoffs/2026-12-25-frontend-to-qa-phase4b-payments.md`.

**Not done**
- `handoffs/2026-12-25-devops-to-frontend-typescript7.md` (tsconfig `baseUrl`) is separate work and untouched.
