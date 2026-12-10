# Backend to frontend: Phase 2 endpoints

All errors are `application/problem+json` with `code`. Schemas live in `@dispatchly/shared` (import them; do not retype).

## Auth
- `POST /auth/login` `{email, password, companySlug?}` -> 200 `{accessToken, refreshToken, expiresIn, session}`. 401 `invalid_credentials` (same for unknown email), 401 `totp_not_supported`, 429.
- `POST /auth/refresh` `{refreshToken}` -> 200 new pair (the old refresh token is dead after use). 401 `refresh_invalid`, `refresh_reused` (family revoked: send user to login).
- `POST /auth/logout` `{refreshToken}` -> 204/200. `POST /auth/logout-all` (bearer).
- 401 `session_stale` on any call = access token predates a revoke; refresh once, then login.
- Tokens are in the JSON body, not cookies. Refresh with a single-flight (one refresh in progress, queue other 401s behind it). Never log tokens.

## Public intake (no auth)
`POST /leads` body: `{widgetKey, name, phone, email?, cityId, serviceId, message?, attribution?: {gclid, fbclid, utmSource, utmMedium, utmCampaign, utmTerm, utmContent, landingPage, referrer}, website?}`. Leave `website` out of the form markup visible to people (hidden honeypot input, must stay empty). Always 201 `{status:"received"}`. 400 field errors (`errors[].path`), 404 unknown widget key, 422 `unknown_city_or_service`, 429 (limit), 413/400 over 32 KB. Capture attribution from the landing URL on first visit and send it unchanged.

## Inbox (ADMIN, CITY_MANAGER, STAFF; SUBCONTRACTOR gets 403)
- `GET /leads?status=NEW,ASSIGNED&channel=&cityId=&serviceId=&assigneeId=&unassigned=true&sla=BREACHED,DUE_SOON&q=&createdFrom=&createdTo=&sort=newest|sla&page=1&pageSize=25` -> `{items: InboxLead[], total}`. `sort=sla` returns only leads awaiting first contact. Staff only ever receive their own leads.
- `GET /leads/:id` -> `LeadDetail` (message, `events[]`, `routing[]` with `explanation` and `candidates`, `sla`). 404 if not visible.
- `POST /leads/:id/reassign` `{assigneeId, reason}` (manager/admin). 200 LeadDetail. 409 `lead_closed`, 422 `assignee_not_eligible` | `same_assignee`.
- `POST /leads/:id/contact` `{note?}` -> 200 LeadDetail. 409 `lead_unassigned` | `lead_closed`. Safe to call twice.
- `sla` = `{state: ON_TRACK|DUE_SOON|BREACHED|MET|NONE, dueAt, minutesLeft, breachedAt, firstResponseMinutes}`. DUE_SOON is under 5 minutes.

## Customers
- `GET /customers?q=&cityId=&tag=&page=&pageSize=` -> paged `Customer`. Merged customers are not listed.
- `POST /customers` `{name, phone, email?, cityId}` (manager/admin): 201 created, 200 matched `{customer, created, matchedBy: PHONE|EMAIL|null, possibleDuplicateId}`.
- `GET /customers/:id` -> `CustomerDetail` (firstTouch, notes, openLeadIds). `GET /customers/:id/timeline?page=&pageSize=` -> paged `TimelineItem` (newest first, up to 100 newest per source).
- `POST /customers/:id/notes` `{body}` -> 201 note.
- `POST /customers/merge` `{survivorId, duplicateId, reason?}` (manager/admin) -> `{survivorId, duplicateId, moved:{leads,quotes,bookings,jobs,invoices,addresses,notes}}`. No undo; confirm in the UI. 404 if either id is out of scope.
- Staff see `lifetimeValueMinor` 0 (invoices hidden by RLS).
