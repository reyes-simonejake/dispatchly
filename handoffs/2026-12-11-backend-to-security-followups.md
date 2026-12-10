# backend -> security: please review
Branch `backend/phase2-followups`.

- **TOTP** (`apps/api/src/auth/totp.ts`, `auth.service.ts`): own RFC 6238 code on `node:crypto`; secret at rest `v1:iv:tag:ciphertext` (AES-256-GCM, AAD bound to the user id); key in `TOTP_ENCRYPTION_KEY` only; `app_totp_consume_step` runs in the same transaction that issues the session. Secrets must be at least 26 base32 characters.
  - Known limits: guessing is bounded by the in-memory, per-instance limiter (10 per 15 minutes per company+email; 20 per minute per IP), not by a database lockout. No recovery codes, no enrolment endpoint. Refresh tokens issued before 2FA is enabled stay valid, so an enrolment endpoint must revoke sessions.
- **`DbContextService.listCompanyIds()`**: sets only `app.role = SYSTEM` and calls `app_system_company_ids()`. Used at boot by the sweeper registrar; no request path reaches it.
- **Message log** (`apps/api/src/messages/`): staff recipients only, masked email, no customer data or free text in bodies.
