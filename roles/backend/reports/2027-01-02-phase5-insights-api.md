# Backend: Phase 5 dashboards API (2027-01-02)

**Built:** `apps/api/src/insights` (6 endpoints), `packages/shared/src/insights.ts` (contract and pure rules), `docs/INSIGHTS.md` (every definition).

**Checked**
- Shared 273 tests, API unit 634, API integration 487 (plus 1 expected failure and 1 todo that were there before).
- `insights.int.test.ts`: totals worked out by hand, month edges in Manila time, voided invoices, campaign attribution, a city manager asking for other cities, import twice and at the same time, export without customer details.
- On the seed (30 days to 31 May 2026), overview and campaign figures equal plain JavaScript arithmetic over the raw rows, as an ADMIN and as a CITY_MANAGER. Each report took 2 to 20 ms.

**Notes**
- No sums are made in the browser or per row: Postgres groups, the API shapes.
- An ad campaign the caller cannot see is folded into its channel, so nothing says it exists.
- A subcontractor or staff member without weekly hours has 0 available minutes, not "always".

**Not tested:** a very large data set (db reviews the plans on their branch), daylight-saving time zones (none supported).

**Follow-ups:** db: INSIGHTS.md section 4 item 2 and section 6. The seed's dates are fixed in May 2026, so "last 30 days" on a live demo is empty unless the demo reset moves them (Phase 6).
