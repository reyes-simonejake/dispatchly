# Security to devops: Phase 2 findings

Details: `roles/security/reports/2026-12-11-phase2-review.md`.

| ID | Sev | Do |
|---|---|---|
| SEC-26 | Low | Set `TRUST_PROXY=1` on the host and smoke-test that two clients do not share a rate limit |
| SEC-28 | Info | Take the Prisma patch that clears the `effect` and `deepmerge-ts` advisories |
