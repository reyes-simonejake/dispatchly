# frontend -> qa
**Task:** three of your specs encode the old layout. Please update them (I did not touch e2e/).
1. `invoices.spec.ts` "the four tiles sit in two rows of two and each can be tapped": the four buttons are now ONE row inside the single summary card (same region "Invoices at a glance", same names). Expect 1 distinct y, 4 buttons; the Drafts click still opens the Drafts tab. They also carry `aria-pressed`.
2. `invoices.spec.ts` "hostile data: the preview dialog holds the paper...": the defect is fixed (scrollWidth 328 = clientWidth 328). Remove `test.fail`.
3. `data-modes.spec.ts` "/invoices: a cut invoice number shows its full text in a tooltip on hover (320px)": the number is no longer cut at 320px (rows are roomier). Use a longer hostile number or assert the tooltip on the customer name only.
Also: tab order is now All, Overdue, Waiting, Drafts, Paid, Void (names unchanged). Row buttons still start with the number, and contain "N days late", "Not sent yet", "Voided", "· ₱x paid" and the "N% paid" image. Header action renamed "Invoice a finished job" -> "Invoice a job".
