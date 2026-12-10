# Backend to security: please review

- Auth: `apps/api/src/auth/auth.service.ts`, `refresh-token.ts` (rotation CAS, reuse detection, HMAC storage, decoy hash, `session_stale`).
- Public intake: `src/intake/*` (unauthenticated write path, rate limits, honeypot, fingerprint with no raw IP, 32 KB cap, error leakage on 404/422).
- Queue: job payloads hold ids and numbers only (no PII in Redis); worker runs under SYSTEM; routing takes a per-city advisory lock.
- Audit: `audit.interceptor.ts` guarantees a row per authenticated mutation; SYSTEM rows have no actorId by RLS design.
- Scoping: 404 for out-of-scope ids, role guards plus RLS; staff narrowed to own leads in queries.
- Known: in-memory rate limits (per instance), TOTP unsupported (accounts refused), BullMQ not exercised against real Redis.
