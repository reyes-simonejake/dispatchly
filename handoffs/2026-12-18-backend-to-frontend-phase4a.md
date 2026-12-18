# backend → frontend
**Task:** Know the new Phase 4a invoice contract so the mock layer and invoice screens can move to it when the 4a API lands. Nothing breaks today.
**Why:** SPEC §6 rule 4. The UI must use the same totals function as the API. It must not compute balances on its own (see `apps/web/src/components/invoices/shared.ts`: `balanceOf`, `paidOf`).
**Link:** `roles/backend/reports/2026-12-18-phase4a-invoice-contract.md`

## Exported from `@dispatchly/shared`. All new and additive; nothing existing changed shape.
- **`computeInvoiceTotals({ lines, discountMinor, vatRateBps, payments })`** returns subtotal, tax, total, `paidMinor`, `amountDueMinor` (never negative) and `creditMinor`. Use it for the printable preview and the "left to pay" figure.
- **`invoiceStatusAfterPayments(status, totalMinor, paidMinor)`** gives the status after a payment or refund. Use it for optimistic UI updates.
- **`InvoiceDetail`** is the existing `Invoice` plus:
  - `customerId`, `jobId`, `quoteId`, `vatRateBps`, `discountReason` (staff only)
  - `amountDueMinor`, `creditMinor`
  - `lines` (`InvoiceLine[]`) and `payments` (`Payment[]`)
  - `voidedAt`, `voidReason`, `createdAt`
- **Inputs:**
  - `CreateInvoiceFromJobInput` (`{ jobId }`; `lines` only for a job without a quote)
  - `SendInvoiceInput` (`dueInDays`, default 7, 0 = due on receipt)
  - `VoidInvoiceInput` (`reason`, 3 to 500 characters)
  - `InvoiceListQuery` (`status`, `cityId`, `customerId`, `jobId`, `overdue=true|false`)
- **For 4b, types only:** `RecordPaymentInput` (no CARD), `CreateRefundInput`, `Refund`.
- **For 4c, types only:** `SelfBillingInvoice`, `SelfBillingLine`.
- **New enums:** `PaymentKind`, `RefundKind`, `RefundStatus`, `SelfBillingStatus`.
- **Problem codes:** `Phase4ProblemCode` (`job_not_done`, `job_has_invoice`, `invoice_frozen`, `invoice_has_payments`, `payment_exceeds_balance`, ...).

## Rules to show in the UI
- Overdue is not a status. The web types still have an `OVERDUE` status; the contract derives it as `isOverdue`. Map it when you switch to the real API.
- A SENT invoice cannot be edited. Offer **Void** (with a reason) and generate a new invoice instead.
- STAFF and SUBCONTRACTOR never see the invoices area.
- An erased customer shows as `Erased customer` (`ERASED_CUSTOMER_NAME`).

**Acceptance:** When the 4a API lands, the invoice screens use these schemas, and no balance or total is computed outside `computeInvoiceTotals`.
