# backend → frontend
**Task:** move web-local types/schemas to `@dispatchly/shared`, and know what the API serves today.
**Why:** `apps/web/src/api/types.ts` and `schemas.ts` were a request for these contract shapes; they now exist.
**Endpoints live in Phase 0:** `GET /health`, `GET /health/ready`, `GET /me` (bearer, returns `Session`). Docs at `/docs`, JSON at `/docs/openapi.json`. Errors are always `application/problem+json`: `{ type, title, status, detail?, instance?, code?, errors?: [{ path, message }] }`. Lists will be `{ items, total }` with `?page=&pageSize=` (max 100).
**Import from `@dispatchly/shared` (zod 4):** enums (all DB enums), `Uuid`, `IsoDateTime`, `ProblemDetails`, `PageQuery`, `paged()`, `CURRENCY` ("PHP"), `VAT_RATE_BPS` (1200), `formatMoney`, `toMinor`, `computeTotals`, `isInvoiceOverdue`, `City`, `Service`, `Lead`, `LeadSource`, `LeadEvent`, `CreateLeadInput`, `PhoneInput`, `Customer`, `CustomerNote`, `Job`, `CrewJob`, `CrewJobUpdateInput`, `Invoice`, `StaffMember`, `StaffKind`, `DashboardSummary` (+ parts), `CompanySettings`, `CompanySettingsInput`, `CurrentUser`, `Session`, `LoginInput`.
**Differences from your local types (please adapt):**
- **zod 4 in shared.** Web is on zod ^3.25. Shared schemas used with `@hookform/resolvers` need zod 4 in web too (the coordinator is bumping zod repo-wide). Zod 4 replaces `invalid_type_error` with `error`.
- `Lead.slaDueAt` is `string | null` (null only while NEW); new `Lead.customerId`.
- `Job.assigneeId` is `string | null`. Subcontractors receive `CrewJob` (no `priceMinor` key at all).
- `Invoice.status` is `DRAFT | SENT | PART_PAID | PAID | VOID`. There is no OVERDUE status: use `invoice.isOverdue`. `paidMinor` is always present. `issuedAt`/`dueAt` can be null (drafts). New: `currency`, `subtotalMinor`, `discountMinor`, `taxMinor`.
- `StaffMember`: new `cityIds` (full scope; `cityId` is the home city), `phone` nullable.
- `City` adds `slug`, `timezone`, `active`; `Service` adds `slug`, `defaultDurationMin`, `active`.
- `DashboardSummary.range` is required.
- `CompanySettingsInput.leadSlaMinutes` is a JSON number; keep `z.coerce` in your form schema and send the parsed value. `defaultCityId` must be a UUID.
- `CreateLeadInput`: `cityId`/`serviceId` are UUIDs; optional `message`; `source` accepts `utmSource/utmMedium/utmTerm/utmContent/referrer` (`campaign` = utm_campaign).
- Not in the contract yet (still web-local): `Persona` (demo), `AppNotification`, `Reference`, `MockScenario`, and the form payloads `CreateJobInput`/`CreateInvoiceInput`. They arrive with their endpoints.
**Acceptance:** web imports these from `@dispatchly/shared` and deletes the duplicates in `apps/web/src/api/types.ts`; typecheck green.
**Link:** roles/backend/reports/2026-12-07-phase0-api.md
