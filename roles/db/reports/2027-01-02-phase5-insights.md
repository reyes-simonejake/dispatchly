# DB report: Phase 5 dashboards (2027-01-02)

**Branch:** `db/phase5-insights`. **Migration:** `20261227000300_insights_access` (policies, two triggers, one CHECK; no table, column or index change).

## Changes
- `campaigns` and `ad_spends`: only ADMIN and SYSTEM write. A CITY_MANAGER reads own-city and company-wide campaigns, and the costs of own-city campaigns only.
- `ad_spends.cityId` is derived from the campaign on every write. A campaign's city change moves its costs with it. The upgrade repairs any row that disagrees.
- Negative impressions or clicks are refused (amounts already were).
- Seed: lower daily cost for three city ads, and a fixed few jobs start 16 minutes later. The random stream is unchanged.

## Speed
No new index or materialised view. The API's queries (captured from the services at `9ccc898`), as the app role under RLS. Database time, large set (100k leads, 50k jobs, 46k invoices, 20k cost rows), median of 5, ADMIN / CITY_MANAGER:

| Report | 30 days | 366 days |
|---|---|---|
| overview | 71 / 88 ms | 412 / 343 ms |
| campaigns | 44 / 44 ms | 216 / 185 ms |
| operations | 7 / 5 ms | 108 / 78 ms |
| money | 4 / 4 ms | 5 / 4 ms |
| conversions | 20 ms | 115 ms |

On the seed every report is under 7 ms. RLS inflates planner estimates, so some query shapes trigger JIT compiling that costs more than the query (900 ms for an 18 ms `LATERAL` variant). The API turns `jit` off for reports.

## Seed dashboard, 2 to 31 May (previous 30 days)
| Ad | Leads | Booked | Jobs | Revenue (PHP) | Cost (PHP) | ROAS |
|---|---|---|---|---|---|---|
| Google Search: Santa Aurelia | 6 | 3 | 2 | 13,000 | 4,276 | 3.04 (4.16) |
| Meta Summer Deep Clean | 24 | 11 | 9 | 60,020 | 28,064 | 2.14 (1.35) |
| Google Brand Terms | 32 | 13 | 11 | 31,880 | 15,306 | 2.08 (2.67) |
| Meta Retargeting | 2 | 1 | 1 | 3,420 | 1,771 | 1.93 (4.23) |
| Google Search: Port Marisol | 6 | 2 | 2 | 4,800 | 4,576 | 1.05 (1.79) |

On time: 40 of 46 started jobs.

```sql
WITH p(name, f, t) AS (VALUES ('current', timestamptz '2026-05-01 16:00Z', timestamptz '2026-05-31 16:00Z'), ('previous', '2026-04-01 16:00Z', '2026-05-01 16:00Z')),
r AS (SELECT p.name, CASE WHEN l.id IS NULL THEN cu."firstTouchCampaignId" ELSE l."campaignId" END AS cid, count(*) jobs,
             sum(coalesce(i."subtotalMinor" - i."discountMinor", q."subtotalMinor" - q."discountMinor")) rev
      FROM p JOIN jobs j ON j.status IN ('DONE','PAID') AND j."deletedAt" IS NULL AND j."completedAt" >= p.f AND j."completedAt" < p.t
      LEFT JOIN customers cu ON cu.id = j."customerId" LEFT JOIN invoices i ON i."jobId" = j.id AND i.status <> 'VOID'
      LEFT JOIN bookings b ON b.id = j."bookingId" LEFT JOIN quotes q ON q.id = b."quoteId" LEFT JOIN leads l ON l.id = q."leadId" GROUP BY 1, 2),
s AS (SELECT p.name, a."campaignId" cid, sum(a."amountMinor") spend FROM p JOIN ad_spends a ON a.day >= (p.f AT TIME ZONE 'Asia/Manila')::date AND a.day < (p.t AT TIME ZONE 'Asia/Manila')::date GROUP BY 1, 2),
le AS (SELECT p.name, l."campaignId" cid, count(*) leads, count(*) FILTER (WHERE l.status = 'BOOKED') booked FROM p JOIN leads l ON l."deletedAt" IS NULL AND l."createdAt" >= p.f AND l."createdAt" < p.t GROUP BY 1, 2)
SELECT s.name, c.name, le.leads, le.booked, r.jobs, r.rev / 100, s.spend / 100, round(r.rev::numeric / s.spend, 2)
FROM s JOIN campaigns c ON c.id = s.cid LEFT JOIN r USING (name, cid) LEFT JOIN le USING (name, cid) ORDER BY 1, 2;
```

## Verified (throwaway local Postgres 16, Redis 7)
- `verify.ts`: 271 passed, 0 failed, fresh and upgraded from a database seeded by `main`. Five of the new checks fail on `main`'s schema.
- Upgrade changes no row except a deliberately planted city mismatch, which it repairs. DOWN: schema dump equals `main`'s.
- Seed twice: same rows apart from database-generated ids (`job_status_events`, one audit row) and that audit row's time.
- A cost insert and a campaign city change in two sessions, both orders: the second waits, no mismatch. `race-check.ts` passes.
- Typecheck, lint (0 errors), unit: shared 265, api 629, web 163.
- Integration, merged with `origin/backend/phase5-insights` at `d83dfce` (not pushed): 488 passed, 1 expected fail, 1 todo.
- Integration, this branch alone: 466 passed, 1 timing assertion failed on a heavily loaded machine (2674 ms against 2500 ms); its file passed on rerun.
- Not run: E2E, Neon.
