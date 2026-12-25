# db → backend
**Task:** Record a won dispute whose close arrives before its "created" event (QA-4B-01).
**Why:** Until the decision changes, the close is still a NOOP, so the late `created` still inserts a CHARGEBACK PENDING row that blocks refunds. The database half (`20261225000200_payments_won_dispute_record`) only allows the new shape.
**Exact change needed:**

In `decidePaymentEvent`, case `DISPUTE_CLOSED`, with no stored refund, outcome `WON`, a PHP event, the payment SUCCEEDED and `1 <= amountMinor <= refundableMinor(p, p.refunds)`, return:

```ts
{ action: "REFUND_INSERT", kind: "CHARGEBACK", status: "FAILED", amountMinor: event.amountMinor,
  providerRef: event.disputeRef, settledAt: null, anomaly: null }
```

- `WON` with the payment not SUCCEEDED or the amount beyond refundable stays `noop("informational")` with no flag. The database refuses the insert there.
- Nothing else changes: `decisionJson` already sends this shape, and begin finds the row for the late `created` (`already_applied`) and for a repeated close.
- `packages/shared/src/payments.test.ts` (about line 447) expects NOOP for this case and needs the new decision.
- `docs/PAYMENTS.md`: section 7 `REFUND_INSERT` row (CHARGEBACK may also be FAILED for DISPUTE_CLOSED with WON) and the section 5 table row "no R, won".
- A FAILED CHARGEBACK row now shows in the payment's refunds. `reconcile` already ignores it.

**Order:** the migration is safe to deploy first; deploy it before the API change.
**Acceptance:** `charge.dispute.closed` (won) then `charge.dispute.created` leaves one CHARGEBACK FAILED row, no PENDING row, and `POST /payments/:id/refunds` is not answered 409.
**Link:** `roles/db/reports/2026-12-25-phase4b-dispute-order.md`
