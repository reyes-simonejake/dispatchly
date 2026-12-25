# db -> devops
**Task:** Run `prisma/verify.ts` in CI (SEC-53).
**Why:** The "proven in verify" claims are only re-proven when someone runs it by hand. The flaky EXPLAIN checks are fixed (assert an index scan and no Seq Scan, never a named index), so it is now stable: 226 checks, 0 failed on five fresh seeds in a row, plus the race check.
**How:** In the db job, after `pnpm db:migrate:deploy`, like the race check, use its own database and a fresh seed, then run it with the owner login:
```
psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -c 'CREATE DATABASE dispatchly_verify'
verify_url="postgresql://dispatchly:dispatchly@localhost:5432/dispatchly_verify"
DATABASE_URL="$verify_url" DIRECT_URL="$verify_url" pnpm --filter @dispatchly/db migrate:deploy
DATABASE_URL="$verify_url" DIRECT_URL="$verify_url" pnpm --filter @dispatchly/db seed
DATABASE_URL="$verify_url" pnpm --filter @dispatchly/db verify
```
Notes: it exits non-zero on any failed check. It rolls every mutation back. It needs a fresh seed (a second run on the same database fails the JOB counter check). It takes a few seconds. It uses `SET LOCAL ROLE dispatchly_app`, so it needs the owner login, not `dispatchly_api`. Make it part of what `ci-ok` waits for.
