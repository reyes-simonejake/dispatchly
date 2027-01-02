#!/bin/sh
# The public demo: the web app alone, with its data in the visitor's browser. No API, database, keys or sign-in.
# Run from the repo root (Vercel does; see vercel.json). The pnpm version is the one in package.json.
set -eu
pnpm="npx --yes $(node -p "require('./package.json').packageManager.split('+')[0]")"
unset VITE_API_URL
export VITE_USE_MOCKS=true
$pnpm --filter @dispatchly/shared build
$pnpm --filter @dispatchly/web build
test -f apps/web/dist/mockServiceWorker.js || { echo "demo build has no mock layer" >&2; exit 1; }
