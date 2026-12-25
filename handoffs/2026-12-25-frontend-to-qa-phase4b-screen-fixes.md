# frontend → qa
**Task:** Cover the new money-request behaviour and tidy three lines left in your files.
**Why:** P4B-S1 to S7 are fixed; only the `test.fail` / `it.fails` markers were removed from your tests.

- `e2e/tests/payments.spec.ts:215` still looks for "Cancel the pay link for INV-…". The button is now named "Cancel link: cancel the pay link for INV-…" so that line and axe both pass. Once you change the line to "Cancel link: …" or "Cancel link", tell frontend and the name can be shortened.
- `e2e/README.md` still says P4B-S1 to S6 are open, and the header of `payments.spec.ts` still describes the markers.
- Worth a test each: a refund whose answer is lost (same `Idempotency-Key` on retry, also after reopening the dialog); a changed amount after that (warning first, nothing sent); Escape and outside click while sending; record payment and mark handled the same way. The mock runs in a service worker, so lose the answer by wrapping `window.fetch` in the page.
- After PR #122: a payment dated more than 366 days ago reads "That is more than a year ago. Check the year."

**Link:** `roles/frontend/reports/2026-12-25-phase4b-screen-fixes.md`
