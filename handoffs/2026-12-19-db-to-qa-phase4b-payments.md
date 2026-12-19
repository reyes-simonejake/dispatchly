# db -> qa
**Task:** Cover the 4b DB behaviour from the API and the e2e side.
**Why:** verify.ts and race-check.ts prove the database; QA proves the API maps and uses it. Report: `roles/db/reports/2026-12-19-phase4b-payments.md`. Security items SEC-43 to SEC-50 are in `handoffs/2026-12-19-security-to-qa-phase4b.md`.

**Exact change needed:**
1. **Integration (as `dispatchly_api`)**: link create twice with the same key returns the same payment (REPLAY) and the same key from another manager or another city never returns the first manager's payment; a different body or invoice with the same key is 422.
2. **Webhook**: a paid event credits once; the same event twice gives one credit (the second is `duplicate`); a wrong amount or currency never credits and leaves an anomaly; a late payment after the link was re-opened is flagged `ORPHAN_PAYMENT`.
3. **Refunds**: two refunds that together exceed the payment: the second is refused (`refund_exceeds_payment`); a refund event with a reference of another payment never settles it.
4. **Sweeper**: a card payment with no session older than 5 minutes is closed `provider_error`; a PENDING refund with no reference past 24 h is flagged and then failed.
5. **Rule 3**: a DONE job becomes PAID only when its invoice is PAID; a refund after that leaves it PAID.
6. **Local run**: DB suites need a migrated + seeded local Postgres 16 (owner URL) and `API_DATABASE_URL` set to the `dispatchly_api` login; Redis only for the integration suites. `race-check.ts` needs its own throwaway database and a reseed afterwards.
7. Fixtures: use runtime-built ids (`cs_`, `pi_`, `evt_`, `re_` plus a counter). Never commit key-shaped literals (gitleaks).
