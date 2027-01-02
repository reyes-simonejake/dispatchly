# Phase 5: dashboards and ad results (QA)

Checked: web head `55c4909` (#135), API `5d71c48` (#133), database `1e4382d` (#134, merged locally only for testing).

## Verdicts
- **#133 API:** pass.
- **#134 database:** pass.
- **#135 screens:** pass, with two Low defects. Its red `e2e-real` check was the two session specs, updated here.

## Results
| Run | Result |
|---|---|
| Demo e2e, whole suite, 2 workers | 313 passed |
| Real-API e2e, whole suite, main's seed | 164 passed, 4 skipped |
| Real-API e2e, whole suite, #134's migration and seed | 164 passed, 4 skipped |
| `payroll.int` and `insights.int`, three runs | 41 of 41 each time |

The one `test.fail` (long campaign name) is counted in "passed".

## Totals added up by hand
A script of its own read the raw rows of each table, added them up in Python and compared every field of every report with the API: 3,813 comparisons per seed, no differences. Periods: 2 to 31 May 2026, April 2026, and 1 March to 8 June 2026; the owner with each city and one service filter, and a city manager. `e2e/real/insights.spec.ts` repeats the main figures with SQL.

| | Owner, May | Manager, May | Owner, April | Manager, April |
|---|---|---|---|---|
| Money earned | 208,710.00 | 110,720.00 | 208,430.00 | 55,970.00 |
| Paid so far | 134,695.00 | 75,270.00 | 180,805.00 | 36,055.00 |
| Jobs / asked / booked | 46 / 124 / 53 | 22 / 47 / 25 | 45 / 96 / 50 | 16 / 34 / 19 |
| Ad cost, main's seed | 119,886.80 | 34,204.63 | 119,647.95 | 35,201.89 |
| Ad cost, #134's seed | 53,993.05 | 4,275.59 | 53,679.47 | 4,400.26 |

Owed now: owner 134,892.80 on 28 invoices, manager 51,032.80 on 12. Approved pay not paid out: 8,560.50. Amounts in PHP.

Speed on the seed, idle machine: every report under 40 ms (target 300 ms).

## Defects
1. **Low, frontend: a long campaign name with no spaces breaks the ad report.** Rename a campaign to 100 characters without spaces, sign in as the owner, open Ads for May 2026. At 360 px the page scrolls about 650 px sideways; at 1440 px the name is drawn over the cost and return. No screen creates campaigns, so only seeded or imported data can do it. Pinned with `test.fail` in `e2e/real/insights.spec.ts`.
2. **Low, frontend: choosing a city straight after a period can drop the period on a slow machine.** Open Overview, press "7 days", then at once choose a city. The address keeps only `city=` and the period is back to 30 days. It happened twice (run and retry) on the CI runner in the keyboard test, and here with Chrome's CPU slowed 20 times but not 1 or 6 times. Likely `useInsightFilters`: the functional `setSearchParams` starts from the last rendered address, which lags the address bar. Not pinned (depends on timing); the keyboard test now waits for the screen to show the period before choosing the city.
3. **Low, demo data: the real-API dashboard opens empty.** The seed's history ends on 1 June 2026, so "30 days" on today's date has nothing in it. The mock demo is not affected.

From reading the code, not reproduced (the seed has no such row): for a job with no inquiry whose customer belongs to another city, a city manager's ad report can only credit "Called or walked in", while the owner looking at the same city sees the customer's first campaign.

**Update, same day:** defects 1 and 2 are fixed on this branch, and the tests for them now pass without `test.fail` or a wait.

## Tests added or changed
- `e2e/tests/insights.spec.ts`, `e2e/fixtures/csv.ts`: demo API.
- `e2e/real/insights.spec.ts`: real API.
- `e2e/real/session.spec.ts`: the next person is expected on the dashboard with a clean address, then the inbox is opened without a reload and checked as before.
- `apps/api/test/integration/payroll.int.test.ts`: "ends a rule once" sends a time one minute back, which the database moves up to its own now.
- `e2e/playwright.real.config.ts`: whole-run limit 10 to 15 minutes.

## Running it
Under a load average of 30 and more, real-API specs fail with 503 `rate_limit_unavailable` (the API gives Redis 150 ms) or hit time limits. All passed on a quieter machine.

## Not tested
Screen readers, touch devices, Firefox and WebKit; the Google Ads and Meta upload templates; an export over 5,000 rows; query plans and speed on large data; signing out while an import or export is still running (the frontend's unit tests cover it). The Playwright MCP server did not connect; exploring was done with the repo's Playwright.
