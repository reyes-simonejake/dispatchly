# Seed dates that can move

**Changed:** `prisma/seed-anchor.ts` (new), `seed.ts`, `seed-payroll.ts`, `verify.ts`, `README.md`.

- `SEED_ANCHOR` sets the seed's "now": empty is the fixed 1 June 2026, `today` is the latest Monday 09:00 UTC that has passed, or a past Monday as `YYYY-MM-DD`. Everything moves by whole weeks.
- The pay story no longer depends on the anchor being the 1st: the refund lands inside the draft half month, and the cash advance names its own month.

**Checked**
- Default seed against `main`'s: the same rows differ as between two runs of `main`-identical code (497 status events and 1 audit row, which already carried the clock or a random id).
- Every Monday from 5 January 2026 to 28 December 2026: the seed finishes, no past event (inquiry, finished job, invoice, payment, refund, pay) is dated after the anchor, and the pay, refund, clash and working-week stories are present.
- A Monday still to come is refused with a clear message (the database refuses pay for a period that has not ended).
- `verify`: 272 passed.

**Not tested:** a hosted database.

**For devops:** a demo reset should run `reseed` with `SEED_ANCHOR=today`, and `.env.example` should list it.
