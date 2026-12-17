# DB report: quote discount reason, CONTRACT step
Branch `db/quote-discount-reason-contract`, migration `20261217000100_quote_discount_reason_required` (new, DOWN block, no applied migration edited). Follows the expand report `2026-12-16-quote-discount-reason-address.md` (#77); backend API (#85) is merged. Verify: **138/138** on Postgres 16 (fresh migrate + seed + verify; was 137, +1 check).

## Schema changes
- Backfill: `UPDATE quotes SET "discountReason" = 'Discount recorded before reasons were required' WHERE "discountMinor" > 0 AND "discountReason" IS NULL`. Identical to `LEGACY_DISCOUNT_REASON` (packages/shared/src/quotes.ts); verify reads the migration file and fails if the text differs.
- `quotes_guard` is `DISABLE`d just before that UPDATE and `ENABLE`d right after, in the same migration transaction (a failure rolls everything back, so it cannot stay off).
- CHECK `quotes_discount_reason_required`: `"discountMinor" = 0 OR "discountReason" IS NOT NULL`, added fully validated in one step (not NOT VALID: such a CHECK is still enforced on every UPDATE, and the quotes table is small). Guarded by an existence test, so a re-run does nothing.
- Not added: "no reason when no discount". The API refuses it (`discount_reason_without_discount`) and clears the reason when a draft discount goes to 0, but a stray reason is harmless and the handoff asked for one CHECK. Say if you want the reverse CHECK too (it would need its own backfill).
- Indexes added: none. RLS: unchanged. Prisma schema: unchanged (CHECKs are not modelled). `prisma validate` ok, `tsc --noEmit` ok.

## Results (throwaway postgres:16-alpine on a free port, container stopped and removed)
- Fresh DB: all migrations, seed, verify 138 passed, 0 failed.
- Verify, new/changed: discount without reason refused on insert and on draft update; dropping the reason of a discounted draft refused (all `quotes_discount_reason_required`); discount to 0 with no reason accepted; new check "contract migration backfill" recreates the legacy state (CHECK dropped; discounted DRAFT, ACCEPTED, with and without reason, and an undiscounted quote), runs the real migration statements twice, and asserts: only reason-less discounted rows changed, `quotes_guard` enabled afterwards (`tgenabled = 'O'`), CHECK validated, guard live again (edit after accept refused "frozen"), a backfilled draft still editable. Seed check: no placeholder in the seed.
- Real legacy data: second DB migrated to the expand step, seeded, 3 discounted quotes (DRAFT, SENT, ACCEPTED) stripped of their reason, then the contract migration deployed: the 2 non-draft rows got the placeholder text (ACCEPTED, SENT), trigger enabled, CHECK validated. (The DRAFT one had the same effect; the seed-check "no placeholder" correctly fails on that DB only.)
- API integration suites against that Postgres 16 (runtime login `dispatchly_api`): `quote-discount-address`, `phase3`, `phase3-gaps`, `security-phase3`: 4 files, 82 passed, 1 todo. Unit `db-errors` 29 passed, including 23514 `quotes_discount_reason_required` -> 422 `discount_reason_required`. Postgres's error text carries the constraint name, which `expectFail` in verify asserts.
- Not run: full integration suite and e2e (not requested).

## Notes
- Re-running verify twice on one DB fails "seeded references ... counter" (pre-existing); after a `reseed` two EXPLAIN checks can fail on stale stats until ANALYZE (pre-existing; a fresh DB passes).

## Backend must update
Nothing. `mapDatabaseError` already maps the CHECK to 422 `discount_reason_required`. Older discounted quotes now return `discountReason = LEGACY_DISCOUNT_REASON`; the UI may show or hide it (already documented in shared).
