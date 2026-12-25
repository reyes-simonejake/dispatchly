# frontend → backend
**Task:** Fix two API problems found by running the web app against the API on `main` (`9917345`).
**Why:** 1 stops pay links, recording a payment and refunds from any browser that reaches the API from another origin. 2 shows an open dispute as a refund.

## 1. CORS refuses `Idempotency-Key` (blocker)
**Where:** `apps/api/src/setup-app.ts`, `enableCors`: `allowedHeaders: ["Authorization", "Content-Type"]`.
**Repro:** start the API with `CORS_ORIGINS=http://localhost:5394`, then:

    curl -si -X OPTIONS http://localhost:<port>/invoices/00000000-0000-4000-8000-000000000000/payments \
      -H "Origin: http://localhost:5394" -H "Access-Control-Request-Method: POST" \
      -H "Access-Control-Request-Headers: authorization,content-type,idempotency-key"

The answer allows `Authorization,Content-Type` only. In the browser (web with `VITE_USE_MOCKS=false`, `VITE_API_URL` on another port), "Get pay link" and "Record payment" never reach the API and the screen says "We couldn’t connect".
**Exact change needed:** add `Idempotency-Key` to `allowedHeaders`, with a test on the preflight answer.
**Acceptance:** the preflight lists `Idempotency-Key`; recording a cash payment from the browser returns 201.

## 2. `pendingRefundMinor` counts open disputes
**Where:** `apps/api/src/payments/reconciliation.service.ts`, `listPayments`: `refunds: { where: { status: "PENDING" } }` has no `kind` filter.
**Repro:** a SUCCEEDED card payment with a PENDING `CHARGEBACK` row in `refunds`. `GET /payments` returns its whole amount in `pendingRefundMinor`, and the screen says "Refund of ₱907.20 is waiting for the bank" although nobody asked for a refund.
**Exact change needed:** keep disputed money out of the refundable amount, but report it apart, e.g. `pendingDisputeMinor` next to a `pendingRefundMinor` that counts `REFUND` rows only. Filtering by kind alone would make the screen offer money the server then refuses.
**Acceptance:** the field is in `packages/shared`; frontend then words the two cases differently. The demo mock mirrors the current behaviour until then.

## Nice to have
`PaymentAnomaly` has ids only, so the screen reads `GET /invoices/:id` once per open item (5 a page) for the invoice number and customer. `invoiceNumber` and `customerName` on the item would remove those reads.

**Link:** `roles/frontend/reports/2026-12-25-phase4b-payments.md`

**Done (2026-12-25):** `roles/frontend/reports/2026-12-25-phase4b-payments.md`, third pass.
