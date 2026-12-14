# qa → devops
**Task:** let the 4 tests in `e2e/real/redis.spec.ts` run in the `e2e-real` CI job (today they report as skipped).
**Why:** `redis.spec.ts` starts its own Redis (and stops/restarts it to test the "Redis down" behaviour), so a Redis service container cannot be used. It skips unless `REDIS_SERVER_BIN` points at a `redis-server` binary. CI shows `4 skipped`, so the shared 60/hour limit across two replicas and the Redis-outage behaviour are not checked there.
**Suggestion (smallest change):** in the `e2e-real` job add a step before the e2e run: `sudo apt-get update && sudo apt-get install -y --no-install-recommends redis-server`, then set `REDIS_SERVER_BIN: /usr/bin/redis-server` in the job env. The apt package on ubuntu-latest is 7.x (check with `redis-server --version`; the tests expect 7). Do not let the apt service start on 6379 and clash with the service container (`sudo systemctl stop redis-server` or install with `policy-rc.d`), the tests use their own free ports. Free tier, no new service.
**Acceptance:** the `e2e-real` summary shows `0 skipped`.
**Link:** roles/qa/reports/2026-12-14-remove-fixed-markers.md
