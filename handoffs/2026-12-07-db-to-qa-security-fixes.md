# db -> qa
**Task:** regression coverage for the security review fixes (`db/security-rls-fixes`). Report: `roles/db/reports/2026-12-07-security-rls-fixes.md`.

## Already covered by `prisma/verify.ts` (run `pnpm --filter @dispatchly/db verify` on a migrated + seeded local database; 44 checks, 23 new)
Each new check fails on the pre-fix schema (20 of 23 fail there; the other three are controls: login lookup, SET NULL links, demo-guard helper) and passes now. Everything runs as `dispatchly_app` via `SET LOCAL ROLE` in a rolled-back transaction.
- **SEC-01:** STAFF and SUBCONTRACTOR read 0 invoices, invoice lines, payments and cannot write them; cannot mark a job PAID even with a SUCCEEDED payment present; see only their own `job_assignments` row; see only assigned jobs; CITY_MANAGER reads payments and writes invoices but cannot insert or change a payment; ADMIN and SYSTEM can.
- **SEC-02:** no role reads or updates `passwordHash`, `totpSecretEnc`, `rateMinor` (also `SELECT *` and `WHERE` on them); readable column set is exactly all-but-three; `app_login_lookup` still works; users/user_cities/user_services visibility by shared city, self, subcontractor self, ADMIN all; `app_user_rates()` per role and company; the three setters per role and company.
- **SEC-03:** STAFF and SUBCONTRACTOR cannot change address, customer, city, schedule, deletedAt or status outside the allowed transitions, cannot insert or delete jobs; can update notes and on-site minutes.
- **SEC-04:** crew cannot delete or insert checklist items, tick only as themselves, cannot edit labels or move items, cannot tick after DONE; DONE with an incomplete checklist stays blocked; managers add or delete only while SCHEDULED.
- **SEC-05:** every FK between two `companyId` tables includes `companyId`; cross-company customer/address/service/user/invoice/refresh-token references fail; cross-city child rows fail; SET NULL links still work.
- **SEC-07:** audit actor must be the caller (SYSTEM: NULL only); routing decisions undeletable by STAFF, ADMIN and the owner, still removed by deleting the lead.
- **SEC-11:** seeded quote tokens are not derivable from the public seed string, are 40+ characters and unique; the demo-admin guard helper.

## What QA should add (needs the real API, which does not exist for these tables yet)
Add each when its endpoint ships, as an authenticated request per persona (admin, city manager A, city manager B, staff, subcontractor, other company):
1. **Money:** a STAFF and a SUBCONTRACTOR token get 403 (not an empty list) on every invoice and payment route; a city manager cannot POST a payment; a Stripe-webhook (SYSTEM) payment marks the job PAID; a manual PAID attempt without a payment returns 422.
2. **Payout visibility:** `GET` assignments/earnings as STAFF returns only own payout; a subcontractor never sees another crew's payout.
3. **Job update surface:** `PATCH /jobs/:id` as crew with `addressId`/`customerId`/`cityId` in the body is rejected (400 from validation, 403 from RLS if validation is bypassed); only progress fields change.
4. **Checklist:** crew `DELETE` of an item is 403/404; DONE with an unticked item is 422.
5. **Users:** `GET /staff` never contains `passwordHash`, `totpSecretEnc` or `rateMinor` for any role; a city manager cannot list another city's staff (404/empty); rate appears only for admin, self and shared-city managers.
6. **Tenant FKs:** `POST` of a job with another company's `customerId` returns 422 (reference not found), never 500 and never a leak of whether the id exists.
7. **Audit:** every mutating endpoint writes one audit row whose `actorId` is the caller; no endpoint accepts an `actorId` from the body.
8. **Demo:** a seed on a non-local database cannot log in as the admin (needs the backend login endpoint).
Seed facts you can rely on: company slug `lumbayan-demo`, every non-admin user password `demo-password`; set `SEED_TOKEN_SECRET` for repeatable quote tokens.
