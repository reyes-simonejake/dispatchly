# security → qa
**Task:** regression tests for SEC-39 and SEC-40, and two kept behaviours from the follow-up review.
**Why:** each fixed finding needs a test that fails if it comes back.
**Exact change needed:**
1. **SEC-39:** a customer with two addresses (both with access notes) and a LOST lead assigned to staff1, created long ago; staff1 has no job with them. `GET /customers/:id/addresses` as staff1 is 403 (or returns no `accessNotes`, `contactName` or coordinates, if backend picks that fix). Managers still get 200.
2. **SEC-40:** unit test on `customerScopeWhere`: a STAFF job closed more than 48h ago, or starting more than 24h ahead, does not bring its customer into scope.
3. **Keep (already true, run in this review):** STAFF on a job DONE 60 days ago get 404 on `/customers/:id`, `/customers/:id/addresses`, `/customers/:id/timeline`, and the customer is not in `GET /customers?q=`.
4. **Keep:** after `POST /jobs/:id/reassign` moves a job inside its window away from a STAFF member, that person gets 404 on `/crew/jobs/:id`, `/customers/:id` and `/customers/:id/addresses` at once.
Also: the API unit suite showed 3 failures once under load (421 of 421 on two re-runs). Worth a look for flakiness.
**Acceptance:** tests 1 and 2 fail on today's `main` and pass after the backend fix; 3 and 4 pass now.
**Link:** roles/security/reports/2026-12-17-phase3-followups-review.md
