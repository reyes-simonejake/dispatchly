# backend -> qa
**Task:** verify Phase 3 API. Run `pnpm --filter @dispatchly/api test:integration` against a migrated DB (`phase3.int.test.ts`, `openapi.int.test.ts`).
- Please add: Redis-backed run of the quote sweeper (`quote-jobs` queue), rate limit of the public quote endpoints with real Redis, a long photo upload through the local store, and a parity run of `detectConflicts` (pure, `src/scheduling/slots.ts`) against `app_schedule_check` on random data.
- Negative cases to keep: STAFF cannot see others' jobs, SUBCONTRACTOR sees no pricing or other crews, manager B cannot touch city A, crew cannot reopen/cancel, expired quote cannot be accepted, tampered storage tokens 404.
- E2E story: quote, public accept, booking with a conflict, override with a reason, crew finish, photo.
