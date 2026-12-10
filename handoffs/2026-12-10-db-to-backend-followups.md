# db -> backend
**Task:** the three requests in `handoffs/2026-12-10-backend-to-db-phase2.md` (on `backend/phase2-leads-routing`). Report: `roles/db/reports/2026-12-10-phase2-followups.md`. Branch `db/phase2-followups`, 3 new migrations, nothing existing edited. Regenerate the client: `pnpm --filter @dispatchly/db generate`.
All functions are `EXECUTE` for `dispatchly_app` only. Use tagged `$queryRaw` and cast uuid parameters.

## 1. `app_system_company_ids()` (SYSTEM only)
```sql
SELECT * FROM app_system_company_ids();   -- setof uuid, one column, ordered by id
```
- Set the session with `app.role = 'SYSTEM'`. No `app.company_id` is needed (that is the point: call it at boot, before any lead).
- Any other role, lower-case `system`, or no session: error `42501` `only the SYSTEM role can list companies`, no rows.
- Then register the repeating `sla-sweep` per id and run each under `runAsSystem(companyId)` as today.
- It is a narrowing, not a boundary: `app.role` is written by the API itself.

## 2. `messages` (sent-messages log)
Prisma model `Message`, enums `MessageKind`, `MessageChannel`, `MessageStatus` (`@dispatchly/db` client). Raw SQL names: table `messages`.
- Kinds: `LEAD_ASSIGNED LEAD_REASSIGNED SLA_BREACH_ALERT FIRST_RESPONSE QUOTE_SENT BOOKING_CONFIRMED JOB_REMINDER JOB_ASSIGNED JOB_COMPLETE INVOICE_SENT PAYMENT_REMINDER PAYMENT_RECEIVED REVIEW_REQUEST MANUAL`. Channels: `EMAIL SMS IN_APP`. Status: `SENT DELIVERED FAILED SKIPPED`.
- Required: `companyId`, `cityId`, `kind`, `channel`, `status`, `template` (`^[a-z0-9][a-z0-9._-]{0,79}$`), `body` (1..4000), exactly ONE of `recipientUserId` / `recipientCustomerId`.
- `EMAIL` needs `subject` (1..200); `SMS` must have none; `IN_APP` optional.
- `FAILED`/`SKIPPED` need `failureReason`; `SENT`/`DELIVERED` need `sentAt`; nothing else may carry them.
- `recipientMasked`: store a MASKED address only (`ne***@example.test`). `provider` defaults `demo-log`.
- Related ids `leadId`, `jobId`, `invoiceId` must be in the same company AND city as the message (composite FKs: a mismatch is `23503`). The customer recipient must have the message's city as home city.
- `dedupeKey` is unique per company: use it so a re-run job cannot log twice, e.g. `sla-alert:<leadId>:<deadline ms>`. A duplicate is `23505` on `messages_company_dedupe_key`: treat as "already sent", not an error.
- A retry is a NEW row (`attempt` + 1). Rows are never updated or deleted (app role: `permission denied`; owner: `messages is append-only`).
- Who may INSERT: ADMIN, SYSTEM, CITY_MANAGER, STAFF, city visible to them, `actorId = app.user_id` (SYSTEM: `actorId` NULL, an actor on a SYSTEM row is refused). SUBCONTRACTOR cannot. A refused insert is `42501` row-level security.
- Who may read: ADMIN/SYSTEM all; CITY_MANAGER their cities; STAFF/SUBCONTRACTOR only rows with `recipientUserId = themself` (never customer messages).
- Tripwire CHECK `messages_no_secret_shape`: `password|passcode|token|secret|api key` followed by `=` or `:` in subject/body is refused (`23514`). Never put a login link, code or quote token in a message.
- Replace the NOTE lead event "manager notified" with a `SLA_BREACH_ALERT` message (keep the NOTE if the timeline should still show it).
- Merge note: `app_merge_customers` does NOT move messages (append-only). Read a merged customer's log by also including rows whose `recipientCustomerId` has `mergedIntoId = survivor`.
- Needs a shared type? `packages/shared` has no Message contract yet: backend owns adding `MessageKind`, `MessageChannel`, `MessageStatus` Zod enums matching the names above.

## 3. TOTP: decision and exact behaviour
**Decision: supported, key stays in the API.** The encrypted secret already reaches the login flow: `SELECT "totpSecretEnc" FROM app_login_lookup($company::uuid, $email)` (unchanged; no app role can read the column directly). No new fetch function was added, because it would duplicate that one.
- Key: env `TOTP_ENCRYPTION_KEY` (32 bytes, base64), AES-256-GCM in the app, stored as a versioned string such as `v1:<iv>:<tag>:<ciphertext>`. Postgres never sees the key, so a dump or branch copy does not hold secret and key together. The database does not enforce the envelope format (existing integration tests store `enc:<name>`); enforce it in `setTotpSecret`.
- Login: lookup, check password, decrypt, verify the code in the app against +/-1 step, then in the SAME `runAsSystem(companyId)` transaction that issues the session:
```sql
SELECT app_totp_consume_step($user::uuid, $step::bigint) AS ok;   -- step = floor(unix seconds / 30) of the matching code
```
  `true`: accept. `false`: replay, answer 401 like a wrong code. `42501` caller is neither that user nor SYSTEM (an ADMIN cannot burn a colleague's step). `P0002` user not found in the session company. `22023` step more than 2 steps from the server clock.
- New column `users."totpLastStep"` (bigint, nullable): readable by every login role (add `totpLastStep: true` to `select` if you use one; a Prisma `findMany` without `select` keeps working), NOT writable by UPDATE.
- Interim if you cannot ship it now: keep 401 `totp_not_supported`; nothing in the database depends on it.
