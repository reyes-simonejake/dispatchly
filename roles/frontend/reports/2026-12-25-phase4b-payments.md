# frontend: Phase 4b payment screens

**Status:** done against mock mode. Nothing has run against the real API (PR #111 is not merged).

**Skills used (in order):** react-patterns, tailwind-v4-shadcn, tanstack-query-best-practices, typescript-react-reviewer, frontend-design, impeccable (its launcher was not run), ui-ux-pro-max, web-design-guidelines, dataviz. All were invoked at the start of the task. They led to: per-action mutation state with keys held across retries, existing tokens and components only, one dark list panel per screen as on invoices, 44 px touch targets, labelled controls, and a books summary made of words and figures rather than a chart.

**MCPs used:** none. context7, playwright and shadcn failed to connect. The repo's own Playwright and axe were used from scripts instead.

**What was built**
- Invoice detail: "Get paid" block with pay link, copy, cancel link, and record payment (owner only).
- `/invoices/payments`: payments list with filters, status tabs, refund and cancel link.
- `/invoices/books`: reconciliation with date range, totals, filters and plain-language flags.
- Tabs linking the three screens. No new side-nav item.
- Mock endpoints built on the shared pure functions, plus a "Demo: customer pays" button that exists in mock builds only.

**Files changed:** `apps/web/src/` only: `api/phase4b.ts`, `api/queries.ts`, `app/router.tsx`, `components/{billing,payments,reconciliation}/`, `components/invoices/invoice-detail.tsx`, `components/common/confirm-dialog.tsx`, `lib/{action-keys,date-range,money-input,payment-words,use-return-focus,invoice-errors}`, `routes/{payments,books,invoices}.tsx`, `mocks/{phase4b,phase4,handlers,fixtures}.ts`, and two test files. One existing fixture behaviour changed: paid jobs no longer all share the same paid-at minute.

**Verified** (2026-12-25, local; GitHub Actions is unavailable)
- `pnpm typecheck`: clean.
- `pnpm lint`: 24 warnings, none on new files.
- `pnpm test` (apps/web): 16 files, 107 of 107 passed.
- `pnpm build`: succeeds, with the existing warning about chunks over 500 kB.
- e2e `invoices`, `a11y`, `access`, `smoke`, `flows`, `data-modes` on port 5392: 170 of 170 passed.
- Throwaway browser scripts at 1440 and 360 px, light and dark: axe (WCAG 2.2 AA) found 0 violations on payments, books, invoice detail, link, record and refund dialogs; focus returns to the opening button after record and refund; cancel link works by keyboard.
- Loading, empty and error states at 360 px; long names and very large amounts at both widths.
- City manager: pay link only. Crew: both new screens refused.
- 503 `payments_unavailable`, forced in the browser: pay link says nothing was charged; a failed cancel leaves the link shown as open; a failed card refund says nothing was refunded.

Fixed during the browser pass: the link card overflowing at 360 px, a wrapped status pill, a squeezed city filter, date boxes dropping typed digits, focus lost after dialogs, and a too-large amount being reported as "above zero".

![Pay link](screenshots/2026-12-25-phase4b-payments/pay-link-1440-light.png)
![Pay link, phone, dark](screenshots/2026-12-25-phase4b-payments/pay-link-360-dark.png)
![Record payment](screenshots/2026-12-25-phase4b-payments/record-payment-360-light.png)
![Payments](screenshots/2026-12-25-phase4b-payments/payments-1440-light.png)
![Refund waiting](screenshots/2026-12-25-phase4b-payments/refund-waiting-360-light.png)
![Check the books](screenshots/2026-12-25-phase4b-payments/books-1440-light.png)
![Check the books, phone, dark](screenshots/2026-12-25-phase4b-payments/books-360-dark.png)
![Failed cancel](screenshots/2026-12-25-phase4b-payments/cancel-failed-360-light.png)

**Contract changes:** none.

**Needs from other roles**
- backend: pending refunds on the payments list, and the anomaly contract on `main`. See `handoffs/2026-12-25-frontend-to-backend-phase4b-payments.md`.
- qa: e2e specs. See `handoffs/2026-12-25-frontend-to-qa-phase4b-payments.md`.

**Risks / open questions**
- Not done: resolving anomalies (its contract is only on PR #111).
- A refund that is waiting for the bank is remembered only in the browser session that asked for it.
- The mock does not produce 503 answers; those paths were forced in the browser and their wording is unit tested.
- Routes, status codes and problem codes were read from PR #111 at `683535e`; a later change there needs a check here.
