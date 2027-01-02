# Public demo hosting

- `vercel.json`, `deploy/demo/{build.sh,serve.mjs}` (new); CI step "Hosted demo build" in the `e2e` job; `.env.example` (`SEED_ANCHOR`); `deploy-plan.md`.
- The public demo is the browser-only build: no API, database, secret or cold start. Nothing is deployed and no account was created.
- Headers: a Content-Security-Policy limited to the site itself plus one script hash, HSTS, `nosniff`, referrer and permissions policies. Inline styles are allowed because the component library sets them.

**Checked:** the built demo served with `vercel.json`'s headers and rewrites: 84 browser tests pass (smoke, flows, quotes, payments), no blocked resource on 16 screens, a missing asset is a 404 and a deep link loads the app.

**Not tested:** Vercel itself. `serve.mjs` copies its rules (files win over rewrites, per its docs); the first deploy needs a look.

**Required secrets:** none. **Rollback:** see `deploy-plan.md`.
