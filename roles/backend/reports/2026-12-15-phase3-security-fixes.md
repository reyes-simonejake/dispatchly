# backend: Phase 3 security fixes (SEC-29, 30, 31, 35, 36, 37)

**Status:** done, PR open. SEC-32 not touched (waiting on a user decision). SEC-33 and SEC-34 are db-owned.
**Files:** `apps/api/src/{photos,common,quotes,jobs,config}`, `packages/shared/src/{common,quotes,jobs,problem-codes}.ts`, `apps/api/README.md`, tests.

## What changed
- **SEC-29** The stored photo is write-once. `LocalStorage.writeStream` hard-links the temp file into place and returns `exists` on `EEXIST`; the PUT route answers 409 `photo_already_uploaded` (new code). This also covers a PUT after the row is READY, since the file is still there. The `StoragePort` contract now says every adapter must be write-once (S3: `If-None-Match: *`). Tests: unit (second write keeps first bytes, no `.part` leftovers) and integration (second PUT after confirm is 409, download equals the original bytes).
- **SEC-30** Any public quote token that is not 20 to 100 characters of `[A-Za-z0-9_-]` is the same 404 (too long no longer 400, NUL no longer 500). The global validation pipe refuses U+0000 anywhere in a body or query string (400 `validation_failed`); shared schemas reject it for the typed name, decline reason, cancel and reopen reasons (`safeText()` in `common.ts`); Postgres 22021 and 22P05 map to 400 as a backstop.
- **SEC-31** Logs and the problem `instance` use the matched route pattern (`/public/quotes/:token/accept`). Without a matched route, long non-id segments are masked.
- **SEC-35** `POST /jobs/:id/reopen` now needs `{ reason }` (3 to 500 characters). Manager-only as before. The audit row carries the reason and the old `completedAt` and `onSiteMinutes` in `before`.
- **SEC-36** The expiry sweep loops `UPDATE ... RETURNING` in batches of 500 and audits exactly the rows it changed.
- **SEC-37 (backend part)** Production now needs `STORAGE_SIGNING_SECRET` and refuses `STORAGE_DRIVER=local` unless `STORAGE_ALLOW_LOCAL_IN_PRODUCTION=true`. Documented in `apps/api/README.md`. `.gitignore` `.data/` is devops. The S3 adapter is still not written.

## Contract changes (frontend please note)
- BREAKING for one call: `POST /jobs/:id/reopen` requires body `{ reason }`. New `ReopenJobInput` in shared.
- New problem code `photo_already_uploaded` (409) on the local upload route (not in OpenAPI).
- Public quote routes: a bad token is always 404, never 400.

## Schema changes needed from the DB role
None. Optional: have `app_quotes_expire_due()` return the changed ids so the sweep can use it instead of inline SQL.

## How to run
`pnpm --filter @dispatchly/api typecheck lint test`. Integration on throwaway PGlite: `phase3.int.test.ts` (30) and `openapi.int.test.ts` (2) pass, each on a fresh database.
Unit 406, shared 104 pass.
