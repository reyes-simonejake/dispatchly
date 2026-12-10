# backend -> devops
Branch `backend/phase2-followups`. Please do these; I did not edit `.github/`, `turbo.json` or `.env.example`.

1. **`API_DATABASE_URL` (SEC-08).** `bootApp` now connects the API under test with it, and falls back to `DATABASE_URL` (owner, still used for fixtures).
   - `ci.yml`, integration job: in the existing "Runtime role check" step, after setting the throwaway password, add `echo "API_DATABASE_URL=$api_url" >> "$GITHUB_ENV"` (the password is already masked).
   - `turbo.json`, `test:integration.passThroughEnv`: add `"API_DATABASE_URL"`. Without this turbo drops it and the tests silently use the owner.
   - Then `api-db-login.int.test.ts` stops skipping its "is not privileged" case. It has never run against a real `dispatchly_api` login, so expect to send me anything that fails.
2. **`TOTP_ENCRYPTION_KEY`** (API, optional). Base64 of 32 random bytes: `openssl rand -base64 32`. Add it empty to `.env.example` and to the hosted secret store. Unset: accounts with 2FA get 401 `totp_not_supported`. Set but weak, or equal to a JWT secret: the API refuses to boot. Losing or changing it locks out every enrolled account, so keep a copy in the secret store. CI needs nothing (tests make their own).
3. **`QUEUE_PREFIX`** (API, optional, default `bull`). Add to `.env.example`. Only needed when two deployments share one Redis.
4. Redis tests now run in the integration job with no change. `SKIP_REDIS_TESTS=true` is a local escape hatch only; never set it in CI.
