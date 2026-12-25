# frontend → qa
**Task:** Add e2e coverage for the Phase 4b payment screens.
**Why:** The screens have unit tests for their logic and mock handlers, and were driven by throwaway Playwright scripts. There is no spec in `e2e/` for them.
**Exact change needed:**
- Owner (`usr-morgan`), `/invoices?seg=open`: pick an invoice, "Get pay link", "Demo: customer pays"; the invoice is Paid and `/invoices/books` shows it as "Matched".
- "Record payment": part amount, then the rest; an amount above what is owed is refused in words.
- `/invoices/payments`: refund a card payment and see "Waiting for the bank" (the mock settles it after 30 seconds); refund a cash payment and see it done at once.
- City manager (`usr-dana`): pay link yes, "Record payment" and "Refund" no. Crew (`usr-rosa`): `/invoices/payments` and `/invoices/books` are refused.
- `/invoices/books`, owner: "Mark handled" needs a note of 3 characters or more; the item leaves the list. City manager: no button. A refund in progress still shows after a reload.
- A disputed payment (the demo has one) says the customer disputed it, never "refund", and has no Refund button.
- Add `/invoices/payments` and `/invoices/books` to the axe list in `tests/a11y.spec.ts`.
- When clicking "Get pay link" after selecting another invoice at 1440 px, wait for the panel heading first: an immediate click can land on the previous invoice's button before the panel swaps.
- Against the real API (#111 is merged): 503 on cancel keeps the link shown as open; 503 on a card refund keeps nothing.
**Acceptance:** Specs pass on `main`.
**Link:** `roles/frontend/reports/2026-12-25-phase4b-payments.md`

**Done:** `roles/qa/reports/2026-12-25-phase4b-screens.md`
