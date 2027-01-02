# Dashboards and ad results (Phase 5)

**Owner:** role-backend. Contract and pure rules: `packages/shared/src/insights.ts`. Inputs: SPEC 4.12 and 4.14, rules 6, 7 and 9, `docs/PHASES.md` Phase 5.

## 1. Endpoints

| Endpoint | Who | What |
|---|---|---|
| `GET /insights/overview?from&to&cityId&serviceId` | ADMIN, CITY_MANAGER | Money, jobs, bookings and reply time, against the previous period, by city, service and week |
| `GET /insights/campaigns?…` | ADMIN, CITY_MANAGER | Cost, people, bookings and money per ad campaign |
| `GET /insights/operations?…` | ADMIN, CITY_MANAGER | On time, cancelled, late replies, how busy each person is |
| `GET /insights/money?cityId` | ADMIN, CITY_MANAGER | What customers owe and how late, pay approved but not paid out. As of now |
| `POST /insights/ad-spend/import` | ADMIN | Ad costs, up to 150 rows, all or none |
| `GET /insights/conversions?from&to&platform` | ADMIN | Paid jobs that began with an ad click, as rows for an upload file |

STAFF and SUBCONTRACTOR get 403 on all of them. The web app turns rows into CSV files with its existing helper, which neutralises spreadsheet formulas.

## 2. What each number means

**Days** are Philippine calendar days (UTC+8). `from` and `to` are both included. The previous period has the same number of days and ends the day before `from`. At most 366 days.

| Number | Definition |
|---|---|
| Job value | Before VAT: subtotal − discount of the job's invoice that is not VOID, else of the quote it was booked from, else none (counted in `unpricedJobs`) |
| Revenue | Job value of jobs DONE or PAID whose `completedAt` is in the period, paid or not |
| Collected | Job value × paid ÷ total of its invoice, rounded per job. After a refund the invoice's paid amount is lower, so this drops too |
| Leads | Leads (not deleted) created in the period |
| Booked | Those same leads that are BOOKED now, whenever they booked. Recent periods therefore still grow |
| First reply | Median minutes from a lead's creation to its first contact, for leads created in the period that got one |
| Waiting, late | Now: leads NEW or ASSIGNED with no first contact; late = past the deadline |
| On time | Of jobs planned in the period that started: started at most 15 minutes after the plan |
| Cancelled | Jobs planned to start in the period that are CANCELLED |
| Late reply | Leads created in the period that were ever flagged late, were first contacted after the deadline, or are still waiting past it |
| How busy | Minutes of jobs not cancelled, planned in the period, inside it ÷ weekly working hours plus extra shifts, less approved time off. Every service, even with a service filter; only jobs in the cities in view |
| Owed | Total − paid of SENT and PART_PAID invoices, **including** VAT. Late is counted from the day after the due day |
| Pay due | Payout of APPROVED statements |

**Which ad gets the money.** The campaign of the lead that the job's quote came from. Without such a lead (a repeat job, or one added by hand), the customer's first-touch campaign. Otherwise the channel without a campaign, and with no customer source, DIRECT.

**ROAS** = revenue ÷ ad cost, both in the same period. An ad that brings in work paid next month looks worse this month and better next month.

## 3. When the ad cost is not shown

A wrong ROAS is worse than none. `spendMinor` is null, with a reason, when:
- `NOT_AN_AD`: organic, referral or direct.
- `NO_CAMPAIGN`: they came from an ad, but the link did not say which one.
- `SHARED`: a company-wide campaign while looking at one city. Its cost is for every city, so comparing it with one city's money would be wrong. A city manager never sees it: it is the whole company's figure.
- `BY_SERVICE`: a service filter is on. Costs are stored per campaign, not per service.

Leads, bookings and money of a shared campaign are still shown, for the cities in view only. An ad campaign with no cost rows in the period costs 0 and has no ROAS.

## 4. Access

1. Every query filters by company and the caller's cities in the API, and RLS enforces the same again.
2. **(db)** `ad_spends` rows with no city become readable and writable by ADMIN and SYSTEM only. All writes to `campaigns` and `ad_spends` become ADMIN and SYSTEM only. A city manager still reads the campaign names, and the costs of their own city's campaigns.
3. Group counts could reveal another city's existence, so a `byCity` row exists only for cities in view, and a `byService` row only when something in view happened.
4. The export holds a click id, a time, an amount and a job reference. No name or contact detail. It is audited, like the import.

## 5. Import and export

- The web app reads the CSV and sends rows. Columns: `campaign` (the `utm_campaign` in the ad links), `day`, `cost`, and optional `impressions` and `clicks`.
- An unknown campaign refuses the whole request (422 `campaign_unknown`, with the row numbers): a typo must not create one. A REFERRAL, ORGANIC or DIRECT campaign cannot have a cost (422 `campaign_not_an_ad`).
- One row per campaign and day. Sending it again replaces it, so a repeated import changes nothing.
- The export lists jobs that are PAID, with `completedAt` in the period, whose own lead carries a `gclid` (Google) or `fbclid` (Meta). Value: before VAT. Over 5000 rows is 422 `export_too_large`.
- Nothing is sent to an ad platform: the demo only makes the file.

## 6. Speed

No cache in the API: the web app already keeps answers for a short time, and a shared cache would be one more place to mix up cities. **(db)** reviews the query plans on the seed and on a much larger data set, and adds indexes where needed. Target: each report under 300 ms on the seed.

Known limit (SEC-89): on a company with about 100,000 jobs a year, ten year-long overviews asked for at once can time out (503) and briefly slow or block others. The 10 s database timeout stops them. A cap on reports running at once is worth adding before a customer of that size.

## 7. Left out

Margin after crew pay, sending conversions to a real or mock endpoint, several currencies, reports by time zone, and scheduled email reports.
