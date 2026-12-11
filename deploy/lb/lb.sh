#!/usr/bin/env bash
# Load-balanced stack (docker-compose.lb.yml). Usage: deploy/lb/lb.sh env|validate|up|smoke|logs|down
set -euo pipefail
cd "$(dirname "$0")/../.."

ENV_FILE=.env.lb # gitignored (.env.*)
dc() { docker compose --env-file "$ENV_FILE" -f docker-compose.lb.yml "$@"; }

# Random throwaway secrets, created once. Hex only, so they are safe inside a postgres:// URL.
gen_env() {
  [ -f "$ENV_FILE" ] && return 0
  (
    umask 077
    for name in LB_DB_OWNER_PASSWORD LB_API_DB_PASSWORD LB_JWT_ACCESS_SECRET LB_JWT_REFRESH_SECRET; do
      printf '%s=%s\n' "$name" "$(openssl rand -hex 32)"
    done >"$ENV_FILE"
  )
  echo "Wrote $ENV_FILE"
}

validate() {
  gen_env
  docker compose -f docker-compose.yml config -q
  dc config -q
  # The image tag lives in the compose file only (`config --images lb` would also list its dependencies).
  image="$(sed -n 's/^ *image: \(nginxinc\/[^ ]*\)$/\1/p' docker-compose.lb.yml)"
  docker run --rm -v "$PWD/deploy/lb/nginx.conf:/etc/nginx/conf.d/default.conf:ro" "$image" nginx -t
}

up() {
  gen_env
  dc build api migrate
  dc up -d --wait postgres redis
  # Migrations are their own step, before the API starts (never on app start).
  dc run --rm migrate
  # The runtime login (SEC-08) has no password until one is set. Passed on stdin, not on a command line.
  password="$(sed -n 's/^LB_API_DB_PASSWORD=//p' "$ENV_FILE")"
  printf "ALTER ROLE dispatchly_api PASSWORD '%s';\n" "$password" |
    dc exec -T postgres psql -q -U dispatchly -d dispatchly -v ON_ERROR_STOP=1
  dc up -d --wait api worker lb
}

case "${1:-}" in
  env) gen_env ;;
  validate) validate ;;
  up) up ;;
  smoke) exec deploy/lb/smoke.sh ;;
  logs) dc ps -a && dc logs --no-color --tail 200 ;;
  down) gen_env && dc down ;;
  *) echo "usage: $0 env|validate|up|smoke|logs|down" >&2; exit 2 ;;
esac
