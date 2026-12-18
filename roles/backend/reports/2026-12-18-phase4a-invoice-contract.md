# backend: Phase 4a invoice contract (contract and pure functions only)
**Status:** done. This is the contract PR. It has no database changes and no endpoints. Next: the db migration PR, then the backend 4a API PR.
**Skills used (in order):** nestjs-best-practices (framing), nestjs-patterns, stripe-payments (shaping the 4b types: no card data, server-side amounts, webhook idempotency), javascript-testing-patterns, owasp-security (self-check of inputs and visibility)
**MCPs used:** none. The work uses only Zod APIs the package already uses; no new library API.

**Files changed:**
- `packages/shared/src/invoice.ts`:
  - rules in JSDoc (snapshot, frozen once sent, DB-assigned number, derived status, what counts as paid, retention, visibility)
  - pure functions: `computeInvoiceTotals`, `paymentNetMinor`, `invoiceStatusAfterPayments`, `invoiceLinesFromQuote`; `isInvoiceOverdue` unchanged
  - schemas: `InvoiceLine`, `Payment`, `Refund`, `InvoiceDetail`, `CreateInvoiceFromJobInput`, `SendInvoiceInput`, `VoidInvoiceInput`, `InvoiceListQuery`, `RecordPaymentInput` (4b), `CreateRefundInput` (4b), `SelfBillingLine` and `SelfBillingInvoice` (4c, types only, strict)
- `packages/shared/src/enums.ts`:
  - proposed DB enums `PaymentKind`, `RefundKind`, `RefundStatus`
  - `SelfBillingStatus` (4c, types only)
- `packages/shared/src/problem-codes.ts`: `Phase4ProblemCode`
- `packages/shared/src/invoice.test.ts`: new, 53 tests
- Handoffs:
  - `handoffs/2026-12-18-backend-to-db-phase4a.md`
  - `handoffs/2026-12-18-backend-to-qa-phase4a.md`
  - `handoffs/2026-12-18-backend-to-security-phase4a.md`
  - `handoffs/2026-12-18-backend-to-frontend-phase4a.md`

**Verified:**
- `pnpm lint`: 0 errors. web has its 26 earlier warnings; shared and api have 0.
- `pnpm typecheck`: 6/6 tasks.
- `pnpm test`, the full turbo run:
  - shared: 161 tests
  - api: 459 tests
  - web: 65 tests
  - all green
- `pnpm --filter @dispatchly/shared build` compiles.

**Design decisions:**
1. **One totals path.** `computeInvoiceTotals` delegates subtotal, tax and total to the existing `computeTotals`, the same path as `computeQuoteMoney`.
   - The rounding rule is unchanged: VAT is taken once per invoice, half away from zero. The existing quote function already works per invoice, so per invoice was kept.
   - Quote and invoice totals agree by construction. A property test checks 2 000 random cases against the quote function and against an independent BigInt oracle.
   - At 12%, an exact half can never happen (12n mod 100 is never 50). The half rule is tested at 5%.
2. **Discount above the subtotal throws** (RangeError), as the quote function already does. The 422 is raised at the API edge.
3. **A deposit or part payment above the total becomes `creditMinor`.** `amountDueMinor` is never negative, and `amountDue − credit = total − paid`.
4. **Overflow guard.** Every amount, the subtotal, the total and the paid sum are bounded by `MAX_MONEY_MINOR` (the Postgres Int column), which is also far below `Number.MAX_SAFE_INTEGER`, so no intermediate result loses precision. Lines are capped at 40 and payments at 50.
5. **Deposits.** A deposit is a `Payment` of kind DEPOSIT, linked to the quote before the invoice exists, then carried onto the invoice. This is why the db handoff makes `payments.invoiceId` nullable.
6. **No draft editing in 4a.** An invoice copied from a quote is never retyped. A mistake means VOID and generate again. Only a job without a quote takes `lines`, and only from a manager.
7. **The invoice number is assigned by the database** on insert from `company_counters` (`INV-000123`, per company, no gaps on rollback). The API never sets it.

**Contract changes:** additive only. No existing schema changed shape; `Invoice` (the list item) is untouched. New exports:
- functions: `computeInvoiceTotals`, `paymentNetMinor`, `invoiceStatusAfterPayments`, `invoiceLinesFromQuote`
- schemas: `InvoiceLine`, `Payment`, `Refund`, `InvoiceDetail`, `CreateInvoiceFromJobInput`, `SendInvoiceInput`, `VoidInvoiceInput`, `InvoiceListQuery`, `RecordPaymentInput`, `CreateRefundInput`, `SelfBillingLine`, `SelfBillingInvoice`
- enums: `PaymentKind`, `RefundKind`, `RefundStatus`, `SelfBillingStatus`
- problem codes: `Phase4ProblemCode`
- `INVOICE_*` constants and `ERASED_CUSTOMER_NAME`

**Needs from other roles:**
- **db:** the 4a migration as specified in the db handoff:
  - enums `PaymentKind`, `RefundKind`, `RefundStatus`
  - `invoices`: `quoteId`, `vatRateBps`, `discountReason`, void fields, a tax CHECK using numeric `round`, status-vs-paid CHECKs, a DB-assigned `INV-` number, one live invoice per job, `invoices_guard`, no delete
  - `invoice_lines`: `priceItemId`, CHECKs, frozen after DRAFT, FK to invoices RESTRICT instead of CASCADE, deferred subtotal check
  - `payments`: nullable `invoiceId`, `quoteId`, `kind`, `currency`, guard, deferred paid check
  - new `refunds` table
  - RLS split per command, with no DELETE for anyone, no access for STAFF or SUBCONTRACTOR, and payments read-only for CITY_MANAGER
  - watch out: `app_merge_customers` re-points `invoices.customerId`
- **qa:** the unit cases in the qa handoff, and the API cases once 4a lands.
- **security:** the payment-path notes in the security handoff, for the 4b review.
- **frontend:** use the new schemas and `computeInvoiceTotals` when the API lands; no change needed now.

**Risks / open questions (owner decisions):**
1. **SEC-19 retention, open.** The working assumption:
   - Invoices, lines, payments and refunds are legal records and are never hard-deleted.
   - Erasing a customer anonymises the customer row (name becomes `Erased customer`, contact details and addresses cleared) and keeps each invoice with its number, dates, lines, amounts, city and payments.
   - Invoices store no bill-to snapshot.

   Philippine invoicing rules may require keeping the buyer's name on issued invoices for years. If the owner wants that, a bill-to snapshot plus a retention exception is a later migration.
2. **Who records cash payments.** Today only ADMIN (and SYSTEM). City managers may need to as well.
3. **Extras done on site** (work beyond the quote) cannot be added to an invoice copied from a quote in 4a. Options: a manager-only adjustment line on DRAFT, or a second invoice. To be decided before 4b.
4. **Self-billing invoices for subcontractors** are a 4c proposal (separate table, strict types with no customer price). Philippine tax rules on self-billing are not modelled; the demo does no real tax (SPEC §9).

**How to run:** `pnpm install && pnpm --filter @dispatchly/shared test`, or `pnpm test` for the whole repo.
