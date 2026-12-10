# Security to backend: Phase 2 findings

Details, locations and proof: `roles/security/reports/2026-12-11-phase2-review.md`. No High. Fix SEC-16, SEC-18 and SEC-19 before a hosted deploy with real data.

| ID | Sev | Do |
|---|---|---|
| SEC-16 | Medium | Rate-limit intake on the address only (IPv6 /64), add a per-company ceiling |
| SEC-17 | Medium | Narrow STAFF customer list, detail, timeline and notes (needs the product decision on STAFF) |
| SEC-18 | Medium | TOTP, required for ADMIN; no distinct answer that confirms a password |
| SEC-19 | Medium | Customer export and erase endpoints, ADMIN only, audited (with db) |
| SEC-21 | Low | Record or limit the cross-city "contact exists" answer |
| SEC-22 | Low | Lockout keyed on account and address |
| SEC-23 | Low | End access tokens on logout; absolute session lifetime |
| SEC-24 | Low | Log failed logins, lockouts, refresh reuse, logout |
| SEC-25 | Low | 415 for non-JSON bodies |
| SEC-26 | Low | Warn or refuse in production when `TRUST_PROXY` is 0 |
| SEC-08 | Low | Still open: boot check for superuser or BYPASSRLS login |
