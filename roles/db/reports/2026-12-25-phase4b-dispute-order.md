# db: phase 4b, won dispute closed before it was opened (QA-4B-01)
**Status:** done (database half)
**Skills used (in order):** prisma-postgres-setup, prisma-orm-setup, supabase-postgres-best-practices, owasp-security
**MCPs used:** none
**Files changed:** `prisma/migrations/20261225000200_payments_won_dispute_record/migration.sql`, `prisma/verify.ts`, `prisma/README.md`, handoff to backend
**Verified:** on a throwaway Postgres 16: migrate, seed, verify 230 passed, 0 failed (the three new checks fail without the migration); `app_payment_event_apply` differs only by the added branch, with the same owner, SECURITY DEFINER, search_path and grants; `payments.int.test.ts` 41 passed with Redis, API under test on `dispatchly_api`; db typecheck passes.
**Contract changes:** none in `schema.prisma` or `packages/shared`. No index or policy change.
**Needs from other roles:** backend: `handoffs/2026-12-25-db-to-backend-phase4b-dispute-order.md`.
**Risks / open questions:**
- The defect is fixed only once the API sends the new decision.
- A won close stores nothing when the payment is not yet SUCCEEDED or the amount is beyond what is left (for example while a refund of ours is PENDING). A `created` that arrives later, after that changes, would still insert a PENDING row.
- A PENDING row already left by this defect is not repaired: its close event is recorded as processed. It needs a manual fix on that database.
