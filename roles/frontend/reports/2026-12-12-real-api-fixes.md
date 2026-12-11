# Frontend report: real-API fixes (F1 to F5), 2026-12-12

Branch `web/real-api-fixes`, based on main. Source: `handoffs/2026-12-12-qa-to-frontend-real-api.md` and `roles/qa/reports/2026-12-12-real-api-smoke.md` (branch `qa/real-api-smoke`). Palette unchanged (ink, white, lime). Mock mode kept; no mock layer in a production build.

## What changed
| # | Fix | Files |
|---|---|---|
| F1 | With the real API a role lands on the first screen it may use (`homePath` = first of `navFor(role)`). A role with none (partner team) lands on a new `/welcome` page: "There's nothing here for your role yet" with Sign out. The permission-denied state no longer links to the page it is on: on the home page it offers Sign out, elsewhere "Go to your home screen". The "Connecting..." pill is gone when nothing is being watched (no queries, or only forbidden ones). | `lib/nav.ts`, `routes/welcome.tsx`, `app/router.tsx`, `components/states/states.tsx`, `routes/route-gate.tsx`, `components/common/live-indicator.tsx` |
| F2 | A cleaner sees only routing decisions that gave the inquiry to them and were not made by hand. A reassigned inquiry shows "Assigned to you by a manager"; the manager's reason and the first owner's text never show. The candidate list ("Who was considered") is manager-only. Works in demo and real mode (same screen). | `lib/routing-view.ts` (+ test), `components/leads/routing-panel.tsx` |
| F3 | The pill reads "Offline, Last updated N min ago" with a hollow ink dot and a "Try again" button when the latest fetch failed (network or 5xx) after the last good one. Healthy look is unchanged. Announced once as a status. | `components/common/live-indicator.tsx` |
| F4 | Explicit sign-out (and "reused" sign-out) clears the query cache, the remembered city and stored per-person UI keys (`dispatchly.ui.*`, new prefix), and replaces the address with `/`. A different person signing in on the same screen starts clean too. An expiry that the same person signs back in from keeps their place. Demo persona switching already navigates home. | `lib/session.tsx`, `lib/use-stored-state.ts` |
| F5 | Booking 429 uses `Retry-After` in plain words ("try again in 1 hour"); without the header: "Please try again later". Sign-in 429 does the same. Server-fault errors no longer say "check your internet connection". "Open their waiting inquiry" is now "Open their inquiry" / "Open 1 of N inquiries". Customer history says "Inquiry received / assigned / update". Booking intro no longer promises 15 minutes at night. | `api/client.ts`, `lib/format.ts` (+ test), `routes/book.tsx`, `components/states/states.tsx`, `components/customers/customer-profile.tsx` |

## Verified
Playwright MCP was opened first; it would not submit the sign-in form after the first run (the click produced no request), so I fell back to a Playwright test-runner script as agreed (retried once). The script drives a production build with the API faked at the network layer (login, leads, failures, 429), against main (before) and this branch (after). Screenshots in `roles/frontend/reports/screenshots/2026-12-12-real-api-fixes/`.

| Check | Before (main) | After |
|---|---|---|
| F1 partner team after sign-in | `/leads`, denied page, link to itself | `/welcome` with Sign out |
| F1 partner opens `/customers` | denied, "Go to your home screen" to `/leads` (denied again) | denied, link goes to `/welcome` |
| F3 API aborted, manager | pill "Live Updated just now" | "Offline Last updated just now Try again" |
| F4 sign out from `/welcome?q=Quinn&open=abc` | address kept | address is `/` |
| F5 booking 429 without header | "Wait about a minute" | "Please try again later" |
| F5 booking 429 `Retry-After: 3600` | "Wait about 60 min" | "Please try again in 1 hour" |

Gates: typecheck, lint (no errors), vitest (37 passed, +4 for routing view and wait text), vite build. `pnpm e2e` result is in the PR.

## Not done / notes
- F2 has no screenshot, only unit tests (needs a reassigned lead and a cleaner session; the mock path uses the same panel).
- The `GET /customers/:id` 404 spam after a merge (cosmetic, F5 last bullet) is not touched.
- Timeline titles "Lead ..." come from the API; the web rewrites the first word. Backend can send "Inquiry ..." and the rewrite becomes a no-op.
- Demo mode has no sign-out, so F4 is real-mode only apart from persona switching.

## Asks
- qa: remove the `test.fail` lines for F1 and F2 in `e2e/real/states.spec.ts` and `e2e/real/story.spec.ts`; F1 now ends on `/welcome` (text "There's nothing here for your role yet"). Add a check that `?q=` is gone after sign-out.
- backend: B3 still needs `Retry-After` (and CORS `Access-Control-Expose-Headers: Retry-After`) on the hourly intake 429; the web now uses it when present. Optionally title customer timeline entries "Inquiry ...".
