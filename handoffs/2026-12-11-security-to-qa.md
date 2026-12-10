# Security to qa: regression tests for Phase 2

Details: `roles/security/reports/2026-12-11-phase2-review.md`. Add each with its fix.

1. SEC-16: six posts from one address with different `User-Agent`s: the sixth is 429.
2. SEC-17: a non-owner STAFF sees no lead event of that lead in the customer timeline.
3. SEC-18: ADMIN cannot get tokens with a password alone.
4. SEC-19: after erase, no phone or email of the customer remains in any table.
5. SEC-20: a duplicate within 10 minutes keeps the new message.
6. SEC-21: a city manager's merge that would move another city's rows is refused.
7. SEC-22: another address cannot lock out the owner.
8. SEC-23: the access token is 401 after logout.
9. SEC-24: a refresh reuse writes an audit row.
10. SEC-25: a form-encoded `POST /leads` is 415.
11. SEC-27: a STAFF session cannot insert into `messages`.

Already true and worth keeping as tests if not covered: another city's manager gets 404 on every lead and customer route.
