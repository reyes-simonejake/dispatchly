# frontend report: Phase 2 on the real contract

Branch `web/phase2-real-api`, based on `main`.

## Done
- Typed client for auth, public intake, leads and customers (`src/api/client.ts`, `src/api/crm.ts`).
- Sign-in screen and session for real mode. Demo persona switcher unchanged in demo mode.
- Public booking form at `/book`: UTM, gclid and fbclid capture (first touch, 90 days), honeypot, validation, 429, unavailable and server error messages. What was typed is kept after a failure.
- Inbox: contract data, 10 s polling, arrival notice, ticking reply countdown, routing reason and history, one-click and chosen hand-over, first contact.
- Customer page: unified timeline, first-touch source, possible duplicates, merge with confirmation.
- Demo mock answers the same contract under `/api/v1` with its own routing and reply timer.

## Token choice
Access **and** refresh tokens live in memory only; nothing in `localStorage` or `sessionStorage`. The API returns the refresh token in JSON, not as a cookie, so a reload means signing in again. Refresh is single-flight, a request is retried once after 401 (including `session_stale`), and only a 400 or 401 from refresh signs the user out. `refresh_reused` shows its own explanation.

## Choices to know about
- Real mode shows only Inquiries and Customers; other screens say "Not connected yet". Status picker, replies, "Add inquiry", tags and notifications are demo only (no endpoints).
- "Give to <name>" sends a default reason, "Quick hand-over from the inbox", because the API requires one.
- Inbox lists are capped at the newest 1000, and the screen says so.
- Booking in real mode is configured by `VITE_WIDGET_*` (see `apps/web/README.md`).
- Layout: names were clipped in the inbox on `main` at 1280 and 360. The owner column is now a fixed width, the City column hides below about 1160px of table width (the city moves under the name), hidden quick actions no longer take space on phones, and drawer subtitles wrap to two lines. Some long names still end in an ellipsis with the full value in a tooltip.
- No colour or token changes.

## Verified
- typecheck, lint (warnings only), unit tests (26 in web), build, SEC-09 test, `contrast` (68 pairs, 0 failing), `E2E_PORT=5477 pnpm e2e` (132 passed).
- Browser, demo (Playwright): booking, lead appearing in an open second tab (8 s), routing, reply timer pass-on, hand-over, first contact, customer timeline; 360 and 768 light and dark and 1280 light for the new screens; empty, loading, error and permission-denied; no horizontal overflow in the scripted check.
- Browser, real mode: **against a throwaway stub that implements the contract, not the real API** (no database or Redis was available). Wrong password, sign-in, nothing in web storage, `session_stale` refresh, reused-token sign-out, 403, 500, empty, booking success, 429 and field error, no demo headers sent.

## Not done
- Never run against the real NestJS API.
- Dark mode at 1280 was not screenshotted.
- Real-mode flows have no e2e coverage (handoff to qa).

## Skills
| Skill | Invoked | What it changed |
|---|---|---|
| frontend-design | yes | Nothing of its own: DESIGN-DIRECTION overrides it. |
| impeccable | yes (context step) | Nothing of its own, same reason. |
| ui-ux-pro-max | yes | Inline field errors, an error summary on the booking form, input kept after a failed send. |
| react-patterns, tanstack-query-best-practices | yes | Query keys per persona and city, optimistic hand-over and contact, cache cleared on sign-out. |
| tailwind-v4-shadcn | yes | No change; existing tokens and primitives reused. |
| web-design-guidelines | yes | Autocomplete and input types on public forms, labelled controls, alert and status roles. |
| typescript-react-reviewer | yes | Self-review pass; removed dead code and fixed the merge summary plurals. |
| dataviz | no | No charts. |

The shadcn MCP and Context7 were not used: no new primitive or library API.

## API needs
`handoffs/2026-12-11-frontend-to-backend-phase2.md`. QA flows: `handoffs/2026-12-11-frontend-to-qa-phase2.md`.

## Screenshots
`roles/frontend/reports/screenshots/2026-12-11-phase2-real-api/` (files named `real-*` are the stub run).
