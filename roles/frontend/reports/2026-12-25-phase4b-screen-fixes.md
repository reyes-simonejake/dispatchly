# frontend: Phase 4b screen fixes (P4B-S1 to S7)

**Status:** done. All seven fixed; QA's markers removed.

## Fixes
- **S2.** Refund, record payment and mark handled cannot be closed while sending (button, Escape, outside click). Outcomes are said even if the form has left the screen. Money requests time out after 45 s. The `Idempotency-Key` now outlives the dialog: an unanswered request is refilled as it was and retried with the same key; a different one first gets a warning and a fresh read, and is sent only on a second press. Offline, a request fails at once instead of being queued. Pay link keeps its key the same way; cancel link needs none (the API treats a repeat as the same cancel) and now says when the outcome is unknown.
- **S1.** `?open=` drives the sheet below 1280 px.
- **S3.** The refusal stays on the invoice until "Got it".
- **S4.** A page past the end steps back to the last page.
- **S5.** Focus goes to the payment row, invoice or heading when the opening button is gone.
- **S6.** The button name starts with "Cancel link".
- **S7.** Commas must group thousands.
- `received_at_too_old` has plain words, and the date field stops at 366 days back.

## Verified
- `pnpm typecheck` 6 of 6, `pnpm lint` passes (24 warnings in apps/web, none in new files), web unit tests 143 of 143, `pnpm build` passes, full e2e 256 of 256 (2 workers).
- Scripts with the repo's Playwright and axe at 1440 and 360 px, light and dark, against the demo mock: each fix, keyboard, no sideways scroll, 0 axe violations. Escape pressed in the same instant as sending: 20 of 20 stayed open.

## Limits
- Unanswered requests are remembered in memory only. After a page reload the screens show what the server has, but a retry gets a new key.
- Not run against the real API or Stripe. The 366-day server refusal arrives with PR #122; until then only the form refuses it.

**Skills:** react-patterns, tailwind-v4-shadcn, tanstack-query-best-practices, typescript-react-reviewer, frontend-design, impeccable (launcher not run), ui-ux-pro-max, web-design-guidelines and dataviz were loaded at the start. They shaped mutation-level handlers, `networkMode`, `aria-disabled` while waiting and the existing tokens only. No charts, so dataviz changed nothing. context7, playwright and shadcn MCPs failed to connect.

**Needs:** none from the API.
