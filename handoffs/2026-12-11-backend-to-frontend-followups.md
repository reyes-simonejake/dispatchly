# backend -> frontend
Branch `backend/phase2-followups`. Additive contract changes in `packages/shared`; no response shape changed.

## Two-step sign-in on `POST /auth/login`
`LoginInput.totp` (6 digits) already existed. All answers are 401 problem details with these `code` values:

| code | meaning | UI |
|---|---|---|
| `invalid_credentials` | bad email or password | as today |
| `totp_required` (new) | password was right, account has 2FA, no code sent | show the code field, resubmit email + password + `totp` |
| `totp_invalid` (new) | wrong or already used code | keep the code field, ask for the next code |
| `totp_not_supported` | server cannot verify codes | "ask an administrator" |

A code works once: after a failed or repeated submit, wait for the next one. Retries count against the 10 per 15 minutes account limit (429). There is no screen or endpoint to turn 2FA on yet, so no demo account has it.

## New enums
`MessageKind`, `MessageChannel`, `MessageStatus`. There is no endpoint to read messages yet.
