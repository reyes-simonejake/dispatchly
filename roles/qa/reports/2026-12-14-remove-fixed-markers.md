# QA report: remove fixed-defect markers (2026-12-14)

Branch `qa/remove-fixed-markers`, based on main `7b7443b`. Tests and docs only.

## Why
CI `e2e-real` (run 49302533504, PR #54) showed `2 failed, 4 skipped, 21 passed`; both failures were "Expected to fail, but passed": D1 (`GET /leads/:id` 500 on seeded leads) and D2 (cleaner sees the first owner's routing text), both fixed by PR #56.

## Changed
- `e2e/real/seeded.spec.ts`: `test.fail` removed (D1), assertion kept.
- `e2e/real/story.spec.ts`: `test.fail` removed (D2), assertions kept.
- `e2e/README.md`: no open expected-defect markers.
- Handoff `handoffs/2026-12-14-qa-to-devops-redis-binary-in-ci.md`: install `redis-server` on the runner and set `REDIS_SERVER_BIN` so the 4 `redis.spec.ts` tests run.

## Stale markers
`grep test.fail e2e`: none left in code. No marker kept; no open defects behind markers.

## Results (throwaway PGlite, 36 migrations + seed; own Redis 7.2.4; `REDIS_SERVER_BIN` set)
RESULTS

## Gaps
Unchanged from `2026-12-14-real-api-followup.md`; Postgres 16 and CI are only verified by the PR checks.
