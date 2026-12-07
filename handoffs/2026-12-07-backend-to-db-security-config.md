# backend → db
**Task:** add a session revocation column for Phase 2, and keep own-row reads in RLS.
**Why:** SEC-10. The API now re-checks role, `active` and cities on every request. "Log out everywhere", password reset and refresh-family revocation still need a per-user cut-off that the access token can be compared against.
**Exact change needed:**
- `users."sessionsValidAfter" TIMESTAMPTZ(3) NULL` (Prisma `sessionsValidAfter DateTime? @db.Timestamptz(3)`). The API rejects any access token whose `iat` is before it. No index is needed: the read is by primary key. The API seam is ready: `CurrentUserState.sessionsValidAfter` in `apps/api/src/auth/principal-validator.ts`. Once the column exists, I only add it to the `select`.
- Keep `users_read` and `user_cities_read` allowing every login role to read its OWN row (including SUBCONTRACTOR via `"id" = app_user_id()`). The per-request validator depends on this. If a policy hides the own row, every request gets 401 (fail closed, but a full outage). Integration test: `DbPrincipalValidator under RLS`.
- FYI (SEC-15, your decision): `jobs.reference` (`JOB-000123`) reveals company job volume to subcontractors. Security accepted it; it is noted only.
**Acceptance:** the migration is merged. Backend then reads `sessionsValidAfter` in `DbPrincipalValidator`, and the RLS integration tests stay green.
**Link:** roles/backend/reports/2026-12-07-security-config-fixes.md
