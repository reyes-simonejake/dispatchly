#!/usr/bin/env bash
# Black-box checks of the running stack (after `pnpm lb:up`). Leaves the rate-limit windows partly used:
# wait a minute before running it again.
set -euo pipefail
cd "$(dirname "$0")/../.."

BASE="http://127.0.0.1:${LB_PORT:-8088}"
dc() { docker compose --env-file .env.lb -f docker-compose.lb.yml "$@"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }
status() { curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$@"; }
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

[ "$(status "$BASE/health")" = 200 ] || fail "/health through the balancer"
[ "$(status "$BASE/health/ready")" = 200 ] || fail "/health/ready (database as dispatchly_api)"
ok "health and readiness through the balancer"

for c in $(dc ps -q); do
  name="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "$c")"
  [ "$name" = lb ] || [ -z "$(docker port "$c")" ] || fail "service $name publishes a port"
done
ok "only the balancer publishes a port"

for _ in $(seq 20); do [ "$(status "$BASE/health")" = 200 ] || fail "/health"; done
replicas="$(dc logs --no-color lb | grep '"GET /health"' | sed -n 's/.* upstream=\([0-9.]*:3000\) .*/\1/p' | sort -u | wc -l | tr -d ' ')"
[ "$replicas" -ge 2 ] || fail "expected 2 replicas to serve /health, saw $replicas"
ok "$replicas replicas served requests"

# Logs go to a file first: `dc logs | grep -q` fails at random under pipefail (grep exits early, SIGPIPE).
dc logs --no-color api >"$tmp/api.log"
dc logs --no-color worker >"$tmp/worker.log"
grep -q 'Queue worker disabled' "$tmp/api.log" || fail "API replicas should not run the queue worker"
if grep -q 'Queue worker disabled' "$tmp/worker.log"; then fail "the worker service has the queue worker off"; fi
ok "only the worker service consumes the queue"

curl -s -D "$tmp/h" -o /dev/null "$BASE/health"
[ "$(grep -ci '^x-content-type-options:' "$tmp/h")" = 1 ] || fail "X-Content-Type-Options missing or duplicated"
grep -qi '^content-security-policy:' "$tmp/h" || fail "Content-Security-Policy missing"
if grep -Eqi '^(x-powered-by:|server: nginx/)' "$tmp/h"; then fail "server version leaked"; fi
ok "security headers"

head -c 40000 /dev/zero | tr '\0' a >"$tmp/big"
code="$(status -X POST -H 'Content-Type: application/json' --data-binary "@$tmp/big" "$BASE/auth/refresh")"
[ "$code" = 413 ] || fail "40 KB body: expected 413, got $code"
ok "body size limit"

# Spoofing: a different forged X-Forwarded-For per request. If any of it reached the API, every request would get
# its own bucket and the API's 60/min limit on /auth/refresh (per replica, so at most 120 here) would never trigger.
: >"$tmp/spoof"
for i in $(seq 150); do
  curl -s -w '\n' --max-time 10 -X POST -H 'Content-Type: application/json' -d '{}' \
    -H "X-Forwarded-For: 203.0.113.$i, 198.51.100.$i" "$BASE/auth/refresh" >>"$tmp/spoof"
  sleep 0.06 # stay under the edge limit, so the 429 can only come from the API
done
grep -q '"code":"too_many_requests"' "$tmp/spoof" || fail "forged X-Forwarded-For changed the rate-limit bucket"
if grep -q '"code":"edge_rate_limited"' "$tmp/spoof"; then fail "paced requests hit the edge limit"; fi
ok "forged X-Forwarded-For does not escape the API rate limit"

# Failover: with one replica stopped, requests still succeed once nginx has re-read DNS (resolver valid=5s).
# The wait is deliberate: a request already waiting on the removed replica at that moment is not retried when only one
# replica remains (nginx gives up retrying once the upstream group has a single peer).
victim="$(dc ps -q api | head -n 1)"
docker stop "$victim" >/dev/null
sleep 7
for _ in $(seq 10); do [ "$(status "$BASE/health")" = 200 ] || { docker start "$victim" >/dev/null; fail "request failed with one replica down"; }; done
docker start "$victim" >/dev/null
ok "serves with one replica down"

seq 200 | xargs -P 40 -I{} curl -s -w '\n' --max-time 10 "$BASE/me" >"$tmp/burst" || true
grep -q '"code":"edge_rate_limited"' "$tmp/burst" || fail "burst was not limited at the edge"
sleep 3
for _ in $(seq 20); do
  curl -s -D "$tmp/h" -w '\n' -X POST -H 'Content-Type: application/json' -d '{}' "$BASE/AUTH/login/" >"$tmp/login"
  grep -q edge_rate_limited "$tmp/login" && break
done
grep -q edge_rate_limited "$tmp/login" || fail "login was not limited at the edge"
grep -qi '^retry-after:' "$tmp/h" || fail "edge 429 without Retry-After"
ok "edge rate limit answers 429 with Retry-After"

echo "Smoke test passed."
