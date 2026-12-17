# QA report: e2e-real failure "another city's manager can open neither the inquiry nor the customer"

Date: 2026-12-17. Branch: qa/fix-e2e-real-story-cross-city. Verdict: TEST BUG (race), not a product regression.

## Root cause
`e2e/real/story.spec.ts` (the cross-city test) types the customer name into the Customers search box, asserts
"no such cell" (true immediately, because the other city's manager never sees that customer), then at once does
`history.pushState('/customers?open=<id>')` + popstate.

The search box writes `?q=` to the address after a 200 ms pause (`components/data-table/toolbar.tsx`). On a slow
runner that write lands after the test's pushState and rewrites the address from an older copy, so `?open=` is
dropped and the drawer closes. CI trace confirms it: the page requested `GET /customers/<id>`, got 404 (so the drawer
did open), then the drawer was gone and no dialog was on screen, 15 s later.

Not date dependent and not caused by #70/#71/#72/#66: the product still shows "You can't open this customer" for
another city's manager (API still returns 404 for every route; that test passes). CI runners are simply slower than
a warm laptop, and the last green run was a timing win.

Reproduced locally (throwaway Postgres 16 + Redis, ports 55532/56479, real API 3498, web 5498): green at normal
speed, red at 6x CPU throttle (CDP) with the exact CI symptom. After the fix it is green at 6x throttle.

## Fix (tests only)
After the search `fill`, wait for the real signal: `await expect(page).toHaveURL(/[?&]q=/)`, then pushState.

## Second flake found while reproducing (also test-only)
"the cleaner's list of what happened does not repeat the first owner's routing text" failed locally 3 of 3 runs on one
seed: it asserted the first owner's first name is absent, but the weighted round-robin can pick the manager herself
(Gina Fajardo is in the rotation), and her name legitimately shows as the actor of "First contact made". Now it asserts
the routing text itself is absent (`Assigned to <first> in `, `Picked by`, `Skipped:`, `Moved from <first owner>`),
which is what defect D2 was about. CI had not hit it yet because the test after the failing one never ran.

## Results
- e2e real-API project: full suite, 2 runs on fresh seeds: 42 passed, 4 skipped (pre-existing skips), 0 failed.
- Cross-city test alone under 6x CPU throttle: pass (fails before the fix).
- e2e mock project: 153 passed.

## Observation for role-frontend (not a blocker, not verified as user-visible)
`useTableUrlState.update` builds the next address from the search params of the last render. Anything that changes the
address inside the 200 ms before the debounced `?q=` write (for example following an in-app link) can lose that change.
Real users go through router links, so it is unlikely to be visible; worth a look when someone is in that file.

## Coverage gaps
- No CPU-throttled run in CI; this class of race is only caught on slow runners.
- The 4 skipped real-API tests are unchanged (skipped by suite design, not by this change).
