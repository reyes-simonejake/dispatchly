# Security to db: Phase 2 findings

Details: `roles/security/reports/2026-12-11-phase2-review.md`.

| ID | Sev | Do |
|---|---|---|
| SEC-19 | Medium | Erase function for a customer; stop copying phone and email into `audit_logs` and merge notes |
| SEC-17 | Medium | If STAFF are not coordinators, narrow customers, leads and lead events in RLS |
| SEC-20 | Low | Do not link email-only matches silently; keep the message on a 10-minute duplicate |
| SEC-21 | Low | Refuse a non-admin merge that would move rows of a city the caller cannot see |
| SEC-27 | Low | Limit `messages` inserts to ADMIN, SYSTEM, CITY_MANAGER |
