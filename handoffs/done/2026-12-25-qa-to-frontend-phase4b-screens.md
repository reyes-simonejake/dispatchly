# qa → frontend
**Task:** Fix seven defects in the Phase 4b payment screens (`main` at 434bde8).
**Why:** Each has an expected-failure test that turns red once fixed; remove its marker then.

Specs: `e2e/tests/payments.spec.ts` (S1 to S6), `apps/web/src/lib/money-input.test.ts` (S7). Demo (mock) mode, owner, 2026-12-07 frozen clock.

## P4B-S1 (Medium): invoice numbers on the money screens do nothing below 1280 px
- Steps: at 360 px (or any width under 1280) open `/invoices/payments`, tap an invoice number. Same from a row of `/invoices/books` and from an open item.
- Expected: that invoice opens. Actual: the invoices list; no sheet, nothing selected.
- Where: `apps/web/src/routes/invoices.tsx:49` (`sheetOpen` starts false and only a row tap sets it, `?open=` is not read); links at `components/payments/payment-row.tsx:42`, `components/reconciliation/books-row.tsx:26`, `open-items.tsx:112`. The job sheet's "Open INV-" link uses the same address.

## P4B-S2 (Medium): "Keep the payment" during "Sending…" does not stop the refund, and nothing says it happened
- Steps: `/invoices/payments` with a slow answer (mock scenario `slow`), Refund, give a reason, press Refund, then "Keep the payment" (or Escape) while it says "Sending…".
- Expected: the dialog cannot be dismissed while sending, or the outcome is announced. Actual: the refund goes through with no message. Reopening and sending a part amount again makes a second refund (new Idempotency-Key): two ₱1.00 refunds reproduced.
- Where: `components/payments/refund-dialog.tsx:126` (and the dialog's `onOpenChange`); `use-payment-mutations.ts` has no success toast for refunds. The record dialog's Cancel is also live while sending, but it does raise a toast.

## P4B-S3 (Low): the "nothing can be paid any more" message vanishes before it can be read
- Steps: open a sent invoice, "Record payment"; pay the invoice from another tab; press Record payment in the first.
- Expected: the person reads that nothing was recorded. Actual: dialog and Get paid block disappear; on the real API the message was on screen for about 60 ms. "Get pay link" on a stale invoice uses the same block.
- Where: `components/payments/get-paid.tsx:31` returns null once not payable, taking the dialog (`:108`) and the error (`:79`) with it.

## P4B-S4 (Low): a page past the end shows an empty list and "981 to 72 of 72 payments"
- Steps: `/invoices/payments?page=99` or `/invoices/books?page=99`. Also reachable by removing the last row of the last page of a tab.
- Where: `routes/payments.tsx:43`, `routes/books.tsx:70`. `open-items.tsx` already steps back; do the same.

## P4B-S5 (Low, accessibility): focus drops to `<body>` when the button that opened a dialog is gone
- Steps: by keyboard, refund a cash payment in full, press Done. Same after recording the whole amount and after "Cancel link".
- Where: `lib/use-return-focus.ts:17` returns early with no fallback (the resolve dialog has one; reuse that).

## P4B-S6 (Low, accessibility): "Cancel link" on a payment row is named "Cancel the pay link for INV-…"
- axe `label-content-name-mismatch` (WCAG 2.5.3): voice control cannot use the words shown.
- Where: `components/payments/payment-row.tsx:73`. A name that starts "Cancel link" passes.

## P4B-S7 (Low): a misplaced comma is accepted as money
- Steps: Record payment (or Refund), type `1,5` or `12,50`. Actual: ₱15.00 or ₱1,250.00, no warning. Expected: refused unless commas group thousands.
- Where: `lib/money-input.ts:8`.

**Acceptance:** the marked tests fail as "expected to fail, but passed"; remove the markers and the suite is green.
**Link:** `roles/qa/reports/2026-12-25-phase4b-screens.md`

**Done:** all seven fixed. Report: `roles/frontend/reports/2026-12-25-phase4b-screen-fixes.md`
