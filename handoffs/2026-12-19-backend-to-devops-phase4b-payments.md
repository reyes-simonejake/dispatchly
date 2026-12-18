# backend -> devops: Phase 4b payments: webhook endpoint, secrets, env
**From:** role-backend, 2026-12-19. **PR:** `backend/phase4b-payments-contract`. Nothing to do until the 4b API PR merges; this is the heads-up. **Read:** `docs/PAYMENTS.md` §10-11.

1. **Env names** (placeholders only in `.env.example`; values in the platform secret store, per environment):
   - `STRIPE_SECRET_KEY` (`sk_test_…` or `rk_test_…` only; a live key refuses boot)
   - `STRIPE_WEBHOOK_SECRET` (`whsec_…`, one per endpoint, so one per preview)
   - `STRIPE_WEBHOOK_TOLERANCE_SECONDS` (optional, default 300)
   - `PAYMENT_RETURN_URL` (new; https web URL Checkout returns to)
   Both Stripe keys empty = payments off (routes 503), API still boots. CI needs NONE of them: tests use a fake signer and a fake provider.
2. **Webhook endpoint in preview:** `POST https://<preview-api>/webhooks/stripe`, events = `STRIPE_HANDLED_EVENT_TYPES` in `packages/shared/src/payments.ts` (12 types). Test mode only. Preview environments are ephemeral, so either one shared test endpoint for a stable preview URL, or leave previews with payments off; owner's choice (free tier, no live account).
3. **Proxy/body:** the route needs the raw body untouched (no body rewriting, no compression changes by the platform proxy) and up to 256 KB; `TRUST_PROXY` must be right so the per-IP rate limit is not shared by everyone.
4. **Secret hygiene:** never echo the secrets in CI logs; secret scanning should flag `sk_live_`, `sk_test_`, `rk_`, `whsec_` patterns in commits.
5. **Migration step:** the 4b db migration (handoff to db) runs in the normal deploy migration step before the API.
