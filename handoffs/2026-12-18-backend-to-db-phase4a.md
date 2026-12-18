# backend → db
**Task:** Phase 4a migration for invoices, invoice lines, payments and refunds, matching the contract in `packages/shared/src/invoice.ts`.
**Why:** The 4a API PR (generate an invoice from a DONE job, send, void, list, detail) and the 4b payment PR cannot start without it. Order inside Phase 4: this contract PR, then your migration PR, then the backend API PR.
**Link:** `roles/backend/reports/2026-12-18-phase4a-invoice-contract.md`

All money is Postgres `integer` minor units (PHP centavos), never numeric/float columns. Timestamps `timestamptz(3)`, UTC. The rules each item enforces are written in the JSDoc at the top of `invoice.ts`; the pure functions there (`computeInvoiceTotals`, `invoiceStatusAfterPayments`, `paymentNetMinor`) are the oracle the CHECKs and triggers must agree with.

## 1. New enums (mirror the shared ones value for value)
- `PaymentKind`: `DEPOSIT`, `PAYMENT`
- `RefundKind`: `REFUND`, `CHARGEBACK`
- `RefundStatus`: `PENDING`, `SUCCEEDED`, `FAILED`
- Do NOT add `SelfBillingStatus` yet: it is a 4c types-only proposal.

## 2. `invoices` (table exists: changes)
New columns:
| column | type | rule |
|---|---|---|
| `quoteId` | uuid NULL | composite FK `(quoteId, companyId)` → quotes, ON DELETE RESTRICT. The accepted quote the lines were copied from. |
| `vatRateBps` | int NOT NULL DEFAULT 1200 | CHECK 0..10000. Snapshot of the rate used. |
| `discountReason` | text NULL | same shape as `quotes_discount_reason_shape`: required when `discountMinor > 0`, null when 0, 3..500 chars trimmed. Copied from the quote. |
| `voidedAt` | timestamptz(3) NULL | |
| `voidReason` | text NULL | 3..500 chars trimmed |

CHECKs (immediate):
- `invoices_tax_matches`: `"taxMinor" = round((("subtotalMinor" - "discountMinor")::numeric * "vatRateBps") / 10000)`. The `::numeric` cast matters: `round(numeric)` is half away from zero, which is exactly `taxMinor()` in `money.ts`. Tax is per invoice, never per line.
- keep `invoices_total_matches` and `invoices_paid_bounds`.
- `invoices_status_money`:
  - `SENT` ⇒ `paidMinor = 0`
  - `PART_PAID` ⇒ `paidMinor > 0 AND paidMinor < totalMinor`
  - `PAID` ⇒ `paidMinor >= totalMinor` (overpayment allowed; reconciliation flags the credit)
  - `VOID` ⇒ `paidMinor = 0`
  - `DRAFT`: any `paidMinor >= 0` (a deposit carried from the quote)
- `(status = 'PAID') = (paidAt IS NOT NULL)`
- `status IN ('SENT','PART_PAID','PAID')` ⇒ `issuedAt IS NOT NULL AND dueAt IS NOT NULL AND dueAt >= issuedAt`
- `(status = 'VOID') = (voidedAt IS NOT NULL AND voidReason IS NOT NULL)`
- `currency = 'PHP'`

Invoice number: per company and sequential, **assigned by the database**. BEFORE INSERT trigger like `jobs.reference`: counter key `invoice_number` in `company_counters`, format `INV-` + 6-digit zero-padded number. The default `''` is replaced, and any other supplied value raises an error. The column never changes. Because it is a counter row (not a sequence) in the same transaction, a rolled-back insert does not use up a number. Voided invoices keep their number, so the issued series has no holes.

One live invoice per job: `CREATE UNIQUE INDEX invoices_one_live_per_job ON invoices ("jobId") WHERE "jobId" IS NOT NULL AND status <> 'VOID'`. The API maps the violation to 409 `job_has_invoice`.

`invoices_guard` BEFORE UPDATE (like `quotes_guard`):
- Transitions allowed: `DRAFT → SENT | PART_PAID | PAID | VOID` (sending an invoice that already carries a deposit can land on PART_PAID or PAID), `SENT → PART_PAID | PAID | VOID`, `PART_PAID → SENT | PAID`, `PAID → PART_PAID | SENT` (refund or chargeback). `VOID` is final.
- Once `OLD.status <> 'DRAFT'`, these are frozen: `number, companyId, cityId, jobId, quoteId, currency, subtotalMinor, discountMinor, discountReason, vatRateBps, taxMinor, totalMinor, issuedAt, dueAt, createdAt`. `number` is frozen always.
- These may still change: `status, paidMinor, paidAt, lastReminderAt, voidedAt, voidReason, updatedAt`.
- **`customerId`: careful.** `app_merge_customers` re-points `invoices.customerId` (customer_merge migration, line 79). Either leave `customerId` out of the freeze, or let only the merge function change it. Do not break merges.
- `deletedAt` must stay NULL on every invoice (legal record, see §6). The simplest way is a CHECK `"deletedAt" IS NULL`.

## 3. `invoice_lines` (table exists: changes)
- Add `priceItemId uuid NULL`, composite FK `(priceItemId, companyId)` → price_items, ON DELETE RESTRICT. It is for reports only; the price is the snapshot.
- CHECKs: `quantity BETWEEN 1 AND 999`, `unitPriceMinor >= 0`, `length(btrim(description)) BETWEEN 1 AND 200`, `sort >= 0`. Keep `invoice_lines_total_matches`.
- `UNIQUE (invoiceId, sort)`.
- Change the FK to invoices from ON DELETE CASCADE to **RESTRICT**.
- Trigger: INSERT or UPDATE is refused when the parent invoice is not DRAFT (SECURITY DEFINER lookup, `search_path` pinned). DELETE is always refused.
- Totals consistency: a DEFERRABLE INITIALLY DEFERRED constraint trigger on `invoices` and `invoice_lines` checks that `invoices.subtotalMinor = Σ invoice_lines.lineTotalMinor` at commit.

## 4. `payments` (table exists: changes)
- `invoiceId` becomes **nullable**. A deposit taken at quote acceptance exists before the invoice does.
- Add `quoteId uuid NULL`, FK `(quoteId, companyId)` → quotes, RESTRICT.
- Add `kind "PaymentKind" NOT NULL DEFAULT 'PAYMENT'`.
- Add `currency char(3) NOT NULL DEFAULT 'PHP'`, CHECK `= 'PHP'`.
- CHECK `invoiceId IS NOT NULL OR (kind = 'DEPOSIT' AND quoteId IS NOT NULL)`.
- CHECK `status IN ('SUCCEEDED','REFUNDED')` ⇒ `paidAt IS NOT NULL`.
- CHECK `(status = 'REFUNDED') = (refundedMinor = amountMinor AND refundedMinor > 0)`, and `status IN ('PENDING','FAILED')` ⇒ `refundedMinor = 0`. Keep `payments_amounts`.
- `@@unique([id, companyId, cityId])` so refunds can carry a composite FK.
- `payments_guard` BEFORE UPDATE:
  - Status moves: `PENDING → SUCCEEDED | FAILED`, `SUCCEEDED → REFUNDED`, and `REFUNDED → SUCCEEDED` only if a chargeback is reversed (4b, optional). `FAILED` is final.
  - After PENDING, `amountMinor, kind, method, currency, quoteId, providerRef` are frozen.
  - `invoiceId` may go from NULL to a value exactly once. This is the deposit carried onto the invoice generated from the same quote: `invoices.quoteId = payments.quoteId`. After that it is frozen.
- Consistency: a deferred constraint trigger checks `invoices.paidMinor = Σ (amountMinor − refundedMinor)` over that invoice's payments with status SUCCEEDED or REFUNDED (`paymentNetMinor`). The API writes `paidMinor` and the derived status in the same transaction; the database proves it.
- Keep `providerEventId` for now. 4b will ask for a `webhook_events` table (provider, eventId PK, type, receivedAt, processedAt; SYSTEM only) as the idempotency record. If it is cheap, add it in this migration.

## 5. `refunds` (new)
| column | type | rule |
|---|---|---|
| `id` | uuid PK | |
| `companyId`, `cityId` | uuid NOT NULL | tenant + city scope |
| `paymentId` | uuid NOT NULL | composite FK `(paymentId, companyId, cityId)` → payments, RESTRICT |
| `kind` | `RefundKind` NOT NULL DEFAULT 'REFUND' | |
| `status` | `RefundStatus` NOT NULL DEFAULT 'PENDING' | |
| `amountMinor` | int NOT NULL | CHECK `> 0` |
| `reason` | text NULL | 3..500 chars trimmed when present (required by the API for REFUND; a CHARGEBACK from a webhook may have none) |
| `providerRef` | text NULL | UNIQUE `(companyId, providerRef)` |
| `createdById` | uuid NULL | FK users; NULL = SYSTEM (webhook) |
| `createdAt` | timestamptz(3) NOT NULL DEFAULT now() | |
| `succeededAt` | timestamptz(3) NULL | CHECK `(status = 'SUCCEEDED') = (succeededAt IS NOT NULL)` |

- Guard: `PENDING → SUCCEEDED | FAILED` only; nothing else changes afterwards; DELETE is refused.
- Deferred consistency: `payments.refundedMinor = Σ refunds.amountMinor` over its SUCCEEDED refunds, which can never be more than `amountMinor` (already covered by `payments_amounts`).
- Indexes: `(paymentId)`, `(companyId, cityId, createdAt)`.

## 6. Retention (working assumption; owner decision SEC-19 still open)
Invoices, invoice lines, payments and refunds are legal records and are **never hard-deleted**:
- no DELETE RLS policy on any of the four;
- a BEFORE DELETE trigger that always raises (this stops the table owner by mistake as well);
- no `deletedAt` on invoices.

Erasing a customer anonymises the `customers` row (name → `Erased customer`, contact fields and addresses cleared) and keeps every invoice row as it is. Invoices store no bill-to name or address snapshot, so nothing personal sits on the invoice itself. If the owner decides the legal-retention exception must keep the bill-to name, that becomes a later migration.

## 7. RLS
The current policies are `FOR ALL`. Split them per command so no role gets DELETE.
| table | ADMIN | CITY_MANAGER | SYSTEM | STAFF | SUBCONTRACTOR |
|---|---|---|---|---|---|
| invoices, invoice_lines | select/insert/update, all cities | select/insert/update, own cities (`app_city_ok`) | select/insert/update | **none** | **none** |
| payments, refunds | select/insert/update | **select only**, own cities | select/insert/update (webhook, workers) | **none** | **none** |

- A subcontractor never reads a customer invoice, payment, refund or any internal price. In 4c they get their own **self-billing invoices** only (`payeeId = app_user_id()`), in a separate table whose lines have no customer price column at all (contract: `SelfBillingInvoice`, `SelfBillingLine`, both strict). This is not part of 4a; it is listed so the 4c design keeps that table separate from `invoices`.
- STAFF sees no invoice. In 4c they see only their own pay statement lines.
- Open question for the owner, not for you: should a CITY_MANAGER record cash payments? Today only ADMIN/SYSTEM write payments; the contract keeps it that way (`RecordPaymentInput` is ADMIN).

## 8. Seed
- Give each demo DONE job either one DRAFT/SENT invoice copied from its quote, or no invoice yet. Leave one DONE job with no invoice for the demo step "invoice is generated".
- Give at least one invoice a DEPOSIT payment (30% of the total via `bpsOfMinor`), so it is PART_PAID.
- Make every seeded total come from the same arithmetic as `computeInvoiceTotals`. The CHECKs will refuse anything else.

**Acceptance:**
1. `prisma migrate deploy` is clean on a fresh database and on the current one.
2. The enum parity tests in `packages/shared` still match `schema.prisma`.
3. Each of these fails with `check_violation` (or RLS denies it) in an integration test:
   - an UPDATE of `totalMinor` on a SENT invoice;
   - a line insert on a SENT invoice;
   - a DELETE of any invoice, payment or refund;
   - a second live invoice for the same job;
   - a tax that does not match the 12% rule;
   - STAFF or SUBCONTRACTOR reading invoices;
   - a CITY_MANAGER inserting a payment.
4. Your report gives the migration name and the exact constraint names, so the API can map them to problem codes.
