# db: phase4b-expired-links
**Status:** done
**Skills used (in order):** prisma-postgres-setup, prisma-orm-setup, supabase-postgres-best-practices, owasp-security
**MCPs used:** none
**Files changed:** `prisma/migrations/20261225000100_payments_expired_card_links/migration.sql`, `prisma/verify.ts` (one check), `prisma/README.md`, this report
**Verified:** throwaway `postgres:16-alpine` on 127.0.0.1:55442, removed afterwards. GitHub Actions is not running for this account, so these local runs are the only proof.
- main before the change: `verify` 219 passed, 1 failed (the known flaky "lookups ... answered from indexes" EXPLAIN check).
- main + this migration, after `reseed`: 219 passed, 2 failed. Both failures are index-choice EXPLAIN checks ("crew job list path" and "lookups ... answered from indexes"); the new check passes.
- main + this migration + PR #107 (merged locally, no conflicts), fresh database: `verify` 227 passed, 0 failed.
- `verify` run twice on main without a `reseed` between also failed "seeded references are JOB-000001..N" (counter 152, 150 jobs) and a third EXPLAIN check (`quotes_open_expiry_idx`). The counter is left advanced by the earlier run, and a `reseed` clears it.
- `pnpm --filter @dispatchly/db typecheck` passes.
- DOWN block run by hand, function gone, `migrate deploy` re-applied it; `to_regprocedure('app_card_links_past_expiry(timestamptz,integer)')` resolves as `dispatchly_app`.
- EXPLAIN ANALYZE of the function's query: seeded data (101 payments, 0 open card) uses `payments_open_card_idx`, 0.024 ms. With 500 extra open links (rolled back) the planner picks a seq scan of the 601-row table, 0.072 ms. No index added: the partial index already holds only PENDING CARD rows.
**Contract changes:** new database function `app_card_links_past_expiry(p_now timestamptz, p_limit integer DEFAULT 50) RETURNS TABLE ("paymentId" uuid, "sessionId" text)`; no schema.prisma change.
**Needs from other roles:** none. The sweeper on PR #111 already calls this signature and starts using it once the migration is applied. Its integration tests were not run here.
**Risks / open questions:** A link whose session cannot be resolved stays PENDING and stays first in the list (oldest expiry first), so 50 permanently failing ones would starve newer links. That is unlikely at this volume.
