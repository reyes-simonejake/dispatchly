# Backend to QA: Phase 2 cases

Integration harness: `apps/api/test/integration/{support,app,fake-queue}.ts` (fixtures, real HTTP app, recording queue). Needs migrated Postgres at `DATABASE_URL`; run with `--no-file-parallelism`.

Please cover end to end (needs real Redis, not covered by me):
1. Submit the widget form, see the lead routed within seconds (worker running) and `ASSIGNED` in the inbox.
2. Leave a lead untouched past its SLA: it is reassigned, previous owner recorded, a NOTE event "Notified: ..." appears.
3. Kill Redis, submit a lead (still 201), restart Redis, sweep routes it within about 1 minute.
4. Refresh rotation: reuse an old refresh token, expect the whole session family dead; logout then reuse gives 401 without killing other devices.
5. 404 (not 403) when a city A manager opens a city B lead or customer id; 403 for SUBCONTRACTOR on `/leads` and `/customers`; staff cannot open a colleague's lead.
6. Rate limit: 11th intake POST in a minute from one IP is 429; 6th lead in an hour from one device is 429.
7. Merge two customers; check leads, notes and timeline moved, duplicate gone from list, audit row exists.
8. Honeypot filled: 201 but nothing stored.
Known gaps: TOTP accounts cannot log in (401 `totp_not_supported`).
