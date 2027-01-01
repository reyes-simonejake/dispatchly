# db -> backend
**Task:** Use `app_job_payouts` for `GET /jobs/:id/payouts` (on this branch, `db/pay-follow-ups`).

```
app_job_payouts(p_job uuid) RETURNS TABLE ("userId" uuid, "payoutMinor" integer, "locked" boolean)
```

- One row per subcontractor on the job, by the role recorded at DONE, else the current role. Ordered by `userId`. `payoutMinor` may be null.
- ADMIN or CITY_MANAGER of the job's city. Otherwise, and for a missing or deleted job: SQLSTATE 42501 `not allowed`. The existing
  endpoint answers a missing job with its own status, so keep that check before the call if the status should not change.
- `app_job_payout_set` and a direct write now answer 42501 when a CITY_MANAGER targets someone who is now a manager.
- Changing `jobs.deletedAt` on a job that was ever finished is 42501. No API path does it today.

**Acceptance:** the integration tests pass; a subcontractor whose role changed after the job is listed by the recorded role.
