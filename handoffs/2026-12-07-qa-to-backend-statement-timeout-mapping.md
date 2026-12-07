# QA to backend: a timed-out query is not mapped to 503

**Severity:** Medium (wrong status and message under load; no data exposure)
**Found by:** `apps/api/test/integration/db-limits-and-boot.int.test.ts`, "SEC-13: statement_timeout is enforced by Postgres". It is skipped on the in-memory Postgres (which ignores `statement_timeout`) and ran for the first time on real Postgres 16 in CI (PR #23, `integration` job).

## What happens
With `DB_TX_TIMEOUT_MS=1000`, `db.run(..., tx => tx.$queryRaw`SELECT pg_sleep(3)`)` is cancelled in time, so the setting works. But `mapDatabaseError(err)` returns `null` for the error that comes back (`AssertionError: expected null to match object { status: 503 }`), so the global filter would treat it as an unknown error and answer 500.

## Expected
A cancelled statement (SQLSTATE `57014`) or an expired Prisma transaction maps to `503` with `code: "timeout"` (the `57014` case already exists in `apps/api/src/common/db-errors.ts`). So the error from a real Postgres must not be reaching that case: `extractSqlState()` probably does not find the code in this error's shape (Prisma may report it as `Code: \`57014\`` in the message, with backticks, which the `code:\s*"?...` pattern does not match, or in a field that is not `meta.code`).

## To do
1. Log or print the real error object from that test on a real Postgres (CI, or a local compose Postgres 16) and extend `extractSqlState()` / `mapDatabaseError()` for its shape.
2. Add a unit test with that error shape.
3. Remove `.fails` from the integration test; it must then pass in CI.

## Retest
`pnpm --filter @dispatchly/api test:integration` against Postgres 16.
