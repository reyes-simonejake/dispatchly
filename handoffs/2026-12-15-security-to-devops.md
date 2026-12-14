# Security to devops: Phase 3 findings

Details: `roles/security/reports/2026-12-15-phase3-review.md`.

1. **SEC-37 [Low]** Add `.data/` to `.gitignore` now (the local photo store defaults to `.data/photos` under the API directory and is not ignored, so `git add -A` after a demo run could commit customer photos to a public repo).
2. **SEC-37 [Low]** Before a hosted deploy: provision a private S3-compatible bucket (free tier) for photos, set `STORAGE_SIGNING_SECRET` in the secret store, and keep photos off the container disk. Add a CI check that fails if a file under `.data/` is tracked.
3. Nothing else: no new dependency in Phase 3 and `pnpm audit --prod` is clean.
