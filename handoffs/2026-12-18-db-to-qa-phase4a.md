# db -> qa
**Task:** cover the Phase 4a rules at API level once the 4a API lands. DB side is proven by `prisma/verify.ts` (170 checks).
**Link:** `roles/db/reports/2026-12-18-phase4a-invoices.md`

Cases (each must fail with 23514 / 23505 / RLS, as the API's problem code):
- UPDATE of `totalMinor` (or any amount/date/city/job/quote) on a SENT invoice; a line insert/update on a SENT invoice; DELETE of any invoice, payment or refund (permission denied for every API role); a second live invoice for one job (409 `job_has_invoice`), allowed again after VOID; a tax not equal to 12% of (subtotal - discount); discount without reason.
- STAFF and SUBCONTRACTOR read no invoice, line, payment, refund; they get RLS errors on writes. CITY_MANAGER of another city sees none; a CITY_MANAGER cannot insert or change a payment or refund; ADMIN and SYSTEM can.
- Two concurrent invoice creates for one company get distinct, consecutive `INV-` numbers; a rolled-back create does not use a number.
- Customer merge still re-points issued invoices; the API itself cannot change an issued invoice's customer.
- Fixture note: `security-rls.int.test.ts` needs `handoffs/2026-12-18-db-phase4a-security-rls-fixture.patch` (fixtures wrote invalid money).
- Seed demo story: one DONE job with no invoice, one DRAFT, one PART_PAID with a 30% DEPOSIT, SENT and PAID invoices.
