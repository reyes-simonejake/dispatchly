# qa → backend
**Task:** Decide a lower bound for `receivedAt` on a manual payment (`packages/shared/src/invoice.ts:354`).
**Why:** A receipt dated year 1 or 1900 is stored as money received, on an invoice made today. Low.
**Exact change needed:** `POST /invoices/:id/payments` with `receivedAt` `0001-01-01T00:00:00.000Z` answers 201 on the real API (same for 1900). Refuse dates before a sensible floor, or say it is intended. No test added: there is no rule to test against yet.
**Acceptance:** a rule in the contract (QA then adds the test), or "intended" on this file.
**Link:** `roles/qa/reports/2026-12-25-phase4b-screens.md`
