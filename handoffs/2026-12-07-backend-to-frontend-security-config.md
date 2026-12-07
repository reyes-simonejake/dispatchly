# backend → frontend
**Task:** handle the new 401 code and the page cap.
**Why:** two small contract changes from the security fixes.
**Exact change needed:**
- New 401 problem `code: "session_stale"` (`detail: "Sign in to continue."`) on ANY authenticated route. It means the user's role, cities or active state changed after the token was issued. Treat it like `token_expired`: refresh once if a refresh token exists (Phase 2), otherwise send the user to sign in. Do not retry the same token.
- `PageQuery.page` is now capped at `MAX_PAGE` (10000, exported from `@dispatchly/shared`). Values above it get 400. Clamp the pager to it.
- Access tokens now last 10 minutes by default (max 15). `Session.expiresAt` still tells you when.
**Acceptance:** the client maps `session_stale` to the sign-in or refresh flow, and the pager never requests `page > MAX_PAGE`.
**Link:** roles/backend/reports/2026-12-07-security-config-fixes.md
