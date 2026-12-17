# Frontend report, 2026-12-17

Fix: crew checklist ticks raced each other (branch web/crew-tick-race). Each save wrote the server's answer into the screen, but an answer only knows the ticks the server had when it replied, and replies can arrive out of order, so a quick second tick could vanish from the screen. This is why `tests/phase3.spec.ts` "start, tick, finish" failed on `main` CI (run 49782151976, 2 of 2 attempts) and on PR 79.
Change: `crew-job-page.tsx` only. A failed tick now undoes just that step (no whole-job snapshot), no reply is written to the screen, and once the last pending tick is saved the job is read again.
Proof: the existing e2e test, 40 repeats on 8 workers, failed 5 times before and 0 times after (80 of 80 passed with the extra run). Lint, typecheck and web unit (56) pass.
Not done: no new test. A two-tap test passed with and without the fix on the mock, so it proved nothing; the existing test is the one that catches it under load.
