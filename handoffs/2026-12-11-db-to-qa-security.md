# DB to QA: Phase 2 security fixes

Covered at database level by `prisma/verify.ts` (84 checks; the 7 new ones and 1 changed one fail on `main`).
Wanted at API / E2E level:
- STAFF: `GET /customers` lists only customers of own leads and jobs; another one is 404 on get, timeline and note.
- Manager reassigns with a reason: the new owner's `GET /leads/:id` and customer timeline never contain the reason; the manager's do.
- Lead reassigned away: the previous owner loses the lead and (with no other tie) the customer.
- STAFF can still record first contact and add a note on a tied customer.
- City manager merge where the duplicate has a lead in another city: 403; admin: 200.
- Public form: victim's email with another phone makes a flagged lead; a repeat within 10 minutes with the same phone keeps one lead and shows the second message on the timeline.
- The seeded "Nena Tolentino" staff message no longer states the reason (visual snapshots of messages may differ).
