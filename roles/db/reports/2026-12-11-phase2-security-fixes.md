# db: Phase 2 security fixes (SEC-17, 19 part, 20, 21, 27)

**Status:** done. Local runs on PGlite 0.6.3 (Docker was not running; Neon not touched). CI on PR #42 passed, including the integration job on Postgres 16. `verify` is not part of CI, so it has only run on PGlite.
**Skills used:** prisma-orm-setup (Prisma 6 kept), supabase-postgres-best-practices, owasp-security
**Branch:** `db/phase2-security-fixes` from `main` at `cc43542`. Review: PR #39. Does not depend on PR #40.
**Decision applied (user, 2026-12-11):** STAFF see only their own jobs and leads, and what is tied to them.

## Findings
| ID | State | How |
|---|---|---|
| SEC-17 | fixed at database level | `20261211000100`: RLS on leads, customers, addresses, quotes, bookings, routing decisions, lead events, notes; column guards on lead and customer updates; no staff insert of leads (it would grant access to any customer). Backend wording left: handoff item 2. |
| SEC-20 | fixed | `20261211000400`: `leads.matchUnverified` + note; double submit needs the same phone; repeat message kept (once per text, max 5). |
| SEC-21 | db part fixed | `20261211000300`: non-admin merge refused when any moved row is in an unseen city. The "this contact exists elsewhere" 403 on create is backend's. |
| SEC-27 | fixed | `20261211000200`: only managers and SYSTEM insert messages. |
| SEC-19 | **not fixed** | Only: merge no longer copies phone/email into `audit_logs` or notes. Export/erase not built (needs exceptions to three immutability triggers and a retention decision). Design in the backend handoff. |

**Schema:** `leads.matchUnverified boolean not null default false`. **Indexes:** none added. **Seed:** one staff-addressed message no longer states the reassignment reason.

## Results
- `verify`: 84 passed, 0 failed. Against `main`'s migrations (new column added by hand so the seed runs): 76 passed, 8 failed, exactly the new or changed checks.
- One existing check changed on purpose: it asserted STAFF may insert a message; it now asserts refusal.
- API integration: 119 passed, 1 expected fail, 1 skipped (same as `main`). Unit: 225 passed. `migrate diff`: no difference.
- Temporary HTTP probe as STAFF (reassigned lead, customer, timeline, contact, note, intake): passed, no 500s; deleted, not committed.
- The DOWN blocks were executed; the resulting policies, functions, triggers and columns are identical to `main`.
- `EXPLAIN` as STAFF (seeded data): each ownership subquery runs once per statement; lead inbox uses `leads_assigneeId_status_slaDueAt_idx`; customers are a sequential scan of 259 rows (1.6 ms). No claim about larger volumes.

## Left as is (known)
- Messages already addressed to a staff member stay readable after the lead moves away, and name the customer.
- STAFF still see colleagues in their city, and the candidate list (names, load) in automatic routing decisions.
- Customer notes written by managers are visible to staff tied to that customer.
- Audit rows written by merges before this change keep phone/email (dev data only).
- A different phone now creates a separate lead, so one person can make more leads than before, within the intake rate limit (see SEC-16, backend).
