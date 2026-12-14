# Security to backend: Phase 3 findings

Details and evidence: `roles/security/reports/2026-12-15-phase3-review.md`. No Critical or High. Fix 1 to 3 before Phase 3 is called done.

1. **SEC-29 [Medium]** Upload link reusable after confirm: a second PUT replaces the stored bytes after the magic-byte check (run: 204, new bytes downloaded). Make the object write-once (exclusive create in `LocalStorage.writeStream`, refuse a PUT once the row is READY) and put "signed PUT must not overwrite" in the `StoragePort` contract.
2. **SEC-30 [Low]** `%00` in the public quote token, or `\u0000` in the accepted name or decline reason, gives 500. Token pipe: 404 on anything not 20-100 chars of `[A-Za-z0-9_-]`. Shared: reject NUL in every free-text schema.
3. **SEC-31 [Low]** The 5xx log and `instance` hold the raw path, which contains the quote token or a signed photo link. Log the route pattern instead.
4. **SEC-32 [Low]** Crew can read address, contact name and access notes of every past job. Limit `from` to about 7 days back and withhold the address block outside a window around the job (with db, mirror in RLS).
5. **SEC-35 [Low]** Reopen needs a reason (3-500) written to the audit row; keep the old `completedAt` and `onSiteMinutes` in `before`.
6. **SEC-36 [Low]** The expiry sweep audits only the first 500 expired quotes; audit exactly the ids the update changed.
7. **SEC-37 [Low]** Require `STORAGE_SIGNING_SECRET` and refuse `STORAGE_DRIVER=local` in production without an explicit opt-in; write the S3-compatible adapter (private bucket, per-key presign, conditional PUT) before hosted photos.
8. **SEC-33 [Low]** (with db) Stale PENDING photos: sweep them and let a manager soft-delete a photo.
