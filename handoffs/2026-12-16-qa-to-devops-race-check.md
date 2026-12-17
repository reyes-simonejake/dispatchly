# qa -> devops: run prisma/race-check.ts (SEC-34) in CI
**Task:** add the SEC-34 two-session race check to the `integration` job (real Postgres 16 service container). It is the only test that can prove the double-booking lock: PGlite serialises connections, so it passes with or without the fix and cannot replace this. I did not touch `.github/`.

**Confirmed here:** `prisma/race-check.ts` still runs on current main (after #70 and #72) and ends with
`OK: the second booking was refused; only C and the overridden B remain, A was not booked`
(session 1 committed, session 2 refused with 23P01). I could only run it on PGlite locally (no Docker, no Postgres), where that output is expected either way; on real Postgres it is the actual race proof.

**What it needs**
- A migrated AND seeded database, owner login, host localhost (the script refuses anything else via `isLocalTarget()`):
  `DATABASE_URL=<owner url> pnpm --filter @dispatchly/db exec tsx race-check.ts`
- It COMMITS rows and leaves one append-only audit row, so give it its own database, not the one `pnpm test:integration` uses:

```yaml
      - name: Race check (SEC-34, real Postgres)
        run: |
          psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -c 'CREATE DATABASE dispatchly_race'
          race_url="postgresql://dispatchly:dispatchly@localhost:5432/dispatchly_race"
          DATABASE_URL="$race_url" DIRECT_URL="$race_url" pnpm --filter @dispatchly/db migrate:deploy
          DATABASE_URL="$race_url" DIRECT_URL="$race_url" pnpm --filter @dispatchly/db seed
          DATABASE_URL="$race_url" pnpm --filter @dispatchly/db exec tsx race-check.ts
```
(Adjust to however the job already builds the URL. The script exits non-zero when both bookings commit, which is the failure we want CI to catch.) Run it on PRs touching `prisma/` (the `detect` job already treats `prisma/` as an integration trigger).
