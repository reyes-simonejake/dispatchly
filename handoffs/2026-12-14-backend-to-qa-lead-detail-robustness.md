# backend -> qa
**Task:** D1 and D2 fixed on `backend/lead-detail-robustness`.
- D1: every seeded lead opens for a manager (60 of 60 checked, with the seed still unfixed). Remove `test.fail` from `e2e/real/seeded.spec.ts` "every seeded inquiry in a city manager's list opens".
- D2: STAFF no longer get another owner's ASSIGNED lines in `GET /leads/:id` `events` or `GET /customers/:id/timeline`. Remove `test.fail` from `e2e/real/story.spec.ts` "the cleaner's list of what happened does not repeat the first owner's routing text".
- Edge cases to try: a lead handed back to the first owner (they keep their own automatic line); a row with junk in `candidates` (that entry is omitted, logged with ids only).
