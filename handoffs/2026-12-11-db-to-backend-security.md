# DB to backend: Phase 2 security fixes

Branch `db/phase2-security-fixes`. Migrations `20261211000100` to `000400`. Nothing in `apps/**` had to change for the
existing tests to pass (integration 119 passed, 1 expected fail, 1 skipped; unit 225 passed).

## What now behaves differently
| # | Change | What you may need to do |
|---|---|---|
| 1 | STAFF see only their own leads/jobs and the customers, addresses, quotes, bookings, notes and timeline entries tied to them (SEC-17). `/customers*` narrows by itself; other staff's customers are 404. | Update the comment on `CustomersController` ("and their city"). Consider an HTTP test with a STAFF token (none of the customer routes had one). |
| 2 | STAFF cannot read a MANUAL routing decision or a manager's `ASSIGNED` event. On a reassigned lead, `routingExplanation` shows the staff member the last *automatic* explanation ("Assigned to <previous owner> ...") or `null`. | For STAFF, return `null` or "Assigned to you by a manager". |
| 3 | The reason is hidden **by where it is stored**: a MANUAL decision, or an `ASSIGNED` event with a human `actorId`. | Never put a manager's reason in a `STATUS`/`NOTE` event, a SYSTEM-written event, or a message addressed to staff. |
| 4 | STAFF may update only `status`, `firstContactAt`, `lostReason` on a lead and contact details/tags on a customer; they cannot insert leads or customers. A violation raises 42501. | None today. A future staff "add lead/customer" feature needs a manager role or a narrow db function (ask db). |
| 5 | Only ADMIN, SYSTEM, CITY_MANAGER can insert into `messages` (SEC-27). | A notification caused by a staff action must be written as SYSTEM (queue job or `runAsSystem`). |
| 6 | `app_merge_customers` also raises 42501 when the duplicate has rows in a city the manager cannot see (SEC-21). | Check it maps to 403 and widen the OpenAPI text ("A customer is outside your cities"). |
| 7 | Merge note and `audit_logs.before` no longer hold the duplicate's phone/email. | Keep phone/email out of `AuditService` `before`/`after` too. |
| 8 | New column `leads.matchUnverified` (SEC-20), plus a NOTE event on such leads. A different phone now makes a new lead instead of being swallowed by the 10-minute guard; a repeat message is kept as a NOTE ("Sent again from the website form: ..."). | Add the flag to `InboxLead`/`LeadDetail` (contract) so the UI can badge it; let a manager clear it. |

## SEC-19 (not built; proposed design, needs you)
- db: `app_export_customer(id) -> jsonb` and `app_erase_customer(id, reason)`, both SECURITY DEFINER, ADMIN only, covering
  merged duplicates. Erase anonymises customer, leads, addresses, lead events and messages, deletes notes, keeps invoices
  and payments (accounting). The append-only, attribution and first-touch triggers need an exception keyed on
  `current_user` being the function owner, **not** on a session setting (the app role can set those).
- backend: `GET /customers/:id/export`, `DELETE /customers/:id`, ADMIN only, audited with ids only.
- db and backend should agree the retention rules for invoices before this is built.
