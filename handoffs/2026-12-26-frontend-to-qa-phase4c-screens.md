# frontend -> qa
**Task:** Update the nav expectations for the two new items, then cover the Phase 4c screens.

The demo end-to-end suite on this branch: 247 passed, 3 skipped, 6 failed. All 6 failures are the new nav items in `e2e/fixtures/personas.ts`
(`tests/smoke.spec.ts`, "sees exactly the nav items for the role" and "switching persona"). Expected lists:

- admin: `Dashboard, Inquiries, Quotes, Calendar, Jobs, Customers, Invoices, Pay, Team, Settings`
- city managers: `Dashboard, Inquiries, Quotes, Calendar, Jobs, Customers, Invoices, Pay, Team` (their "My pay" is a tab inside Pay)
- staff and subcontractor: `Today, My jobs, My pay`

Then: flows for building and approving a run (including a total that changed), rules, payout amounts and My pay, and `axe` on `/pay`,
`/pay/runs/:id`, `/pay/statements/:id`, `/pay/rules` and `/my-pay`.
