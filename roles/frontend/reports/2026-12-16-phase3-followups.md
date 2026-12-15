# Frontend report, 2026-12-16

Part 1 (PR 71, SEC-32): crew card and job page handle `address: null` + `site`; hidden note "Address shows N hours before the job" (N derived from start minus opensAt) with the opens-at time in en-PH, or "No longer available" after the window; Directions removed while hidden; page refetches at the next window edge; mock derives `site` from the clock (tomorrow's jobs hidden, today's visible). Checked at 360px.
Part 2 (branch web/phase3-followups): reopen needs a reason (dialog, contract schema, mock 422/400); booking sheet no longer wiped (cause: remount, not navigation); finish waits for saved ticks; NUL 400 shown in plain words; cross-row mock 409 could not be reproduced (dialog opens), see handoffs/2026-12-16-frontend-to-qa-phase3-followups.md.
Part 3: skipped, PR 66 still open.
Checks: lint, typecheck, unit (55), build, contrast (68 pairs, 0 failing). Browser: 360px verified for hidden address and reopen dialog; 768 and 1280 were not rechecked for the reopen dialog.
