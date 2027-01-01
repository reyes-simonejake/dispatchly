# frontend: small pay and books fixes

**Status:** done in demo mode. Not run against a real API.
**Skills loaded:** react-patterns, tailwind-v4-shadcn, tanstack-query-best-practices, typescript-react-reviewer, frontend-design, impeccable, ui-ux-pro-max, web-design-guidelines, dataviz. No new screens or charts, so they changed little: the existing pill button size was reused, and plain wording was kept.
**MCPs used:** none (context7, playwright and shadcn failed to connect). Screenshots and checks used the repo's Playwright.

| Fix | What changed |
|---|---|
| W1 | The end date of a rule that has not started is prefilled with the day after it starts, and the help text says so |
| W2 | "Set amount", "End rule", "Change end" and "Change amount" have accessible names that start with those words |
| W3 | My pay shows the city on the picker and the slip; null shows nothing. In the demo, Bea covered one Port Marisol shift |
| W4 | The dialog, job sheet and toast say pay stays blocked until an amount is set if there is no standard rate |
| Books | Filters build on the address bar, and a date box writes only its own date |
| Corners | "Set amount" and "End rule" are pills like the buttons beside them |

**Books cause.** react-router hands `setSearchParams`' updater the params of the last render, so a functional update alone does not help. Before the fix, editing both boxes in one browser task kept the old start date in the address while the box showed the new one; after it, both stick. The unit test covers `patchFilters` against a memory router, not the rendered screen.

The same stale-updater pattern is in `useTableUrlState`, `useUrlPage` and other one-key setters. None of them writes a second field from drawn values, and each is a single control, so they were left alone.

**Verified:** typecheck, lint (0 errors), 163 unit tests, build, contrast (68 pairs, 0 failing). Demo e2e: 277 passed, 3 skipped, 5 failed (expected, below). Screens checked at 1440px and 360px.

**For qa** (`e2e/**` not edited):
- `tests/pay.spec.ts` fails at: line 282 (`Set the amount for` is now `Set amount for`; `Change the amount for` is now `Change amount for`; toast is now "No agreed amount for Silangan Crew on this job"; sheet says "No agreed amount"), line 342 and 403 (`Set the end of the rule for X` is now `End rule for X` or `Change end for X`), line 432 twice (`MY_KEYS` needs `cityName`). The regex on line 418 should change too, or it passes for the wrong reason.
- Remove `test.fail` from the W1 test, and the `KNOWN_RULE` exclusion.
- **The W2 pin does not turn red.** `settled()` times out before axe runs, because that test lacks `page.emulateMedia({ reducedMotion: "reduce" })`. Add it and remove `test.fail`.
- Tried on a copy outside the repo with those updates: `pay.spec.ts` gave 24 passed and the names test failing in `settled()`. With the reduced-motion line it passed, and with the exclusion removed the four axe scans and the names test passed.
- `real/pay.spec.ts` lines 224, 237, 241, 253 and 348 use the old names.
- `real/payments.spec.ts:241` no longer needs its wait between the two date boxes.

**Not tested:** real API, real e2e suite, screen reader or voice control, dark mode by eye (axe only, on the pay screens), a null `cityName` on screen.
