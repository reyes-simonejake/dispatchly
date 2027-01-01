import { Injectable } from "@nestjs/common";
import {
  AgeingBucket,
  ageingBucket,
  CampaignReport,
  InsightOverview,
  type InsightQuery,
  type InsightResults,
  type MoneyInsightQuery,
  MoneyReport,
  ON_TIME_GRACE_MINUTES,
  OperationsReport,
  periodInstants,
  previousPeriod,
  REPORT_TIME_ZONE,
  weekStart,
} from "@dispatchly/shared";
import { Prisma } from "@prisma/client";
import type { Principal } from "../auth/principal.js";
import { DbContextService } from "../db/db-context.service.js";
import { parseWorkingHours } from "../routing/working-hours.js";
import { availableMinutes } from "./availability.js";
import { citiesInView, finishedJobs, inCities, newLeads, plannedJobs } from "./insight-scope.js";

interface JobGroup { cityId: string | null; serviceId: string | null; week: string | null; jobs: number; unpriced: number; revenue: number; collected: number }
interface LeadGroup { cityId: string | null; serviceId: string | null; leads: number; booked: number; reply: number | null }
interface CampaignJobs { campaignId: string | null; channel: CampaignReport["rows"][number]["channel"]; jobs: number; revenue: number }
interface CampaignLeads { campaignId: string | null; channel: CampaignReport["rows"][number]["channel"]; leads: number; booked: number }
interface Spend { campaignId: string; spend: number; impressions: number; clicks: number }

const DAY_MS = 86_400_000;
const AD_CHANNELS: readonly string[] = ["GOOGLE_ADS", "META_ADS"];
const nextWeek = (d: string) => new Date(Date.parse(d) + 7 * DAY_MS).toISOString().slice(0, 10);
const sum = <T>(rows: readonly T[], of: (row: T) => number) => rows.reduce((total, row) => total + of(row), 0);

/**
 * The dashboards (docs/INSIGHTS.md). Every query runs in the caller's RLS transaction, filters by company and the caller's cities itself,
 * and is grouped by Postgres: no report loads rows per job or lead. Sums are float8 on the way out (exact to 2^53 centavos).
 */
@Injectable()
export class InsightsService {
  constructor(private readonly db: DbContextService) {}

  /** This transaction only: RLS makes Postgres overrate these queries and spend about 900 ms compiling one that runs in 20 (db, Phase 5). */
  private async tx() {
    await this.db.tx.$executeRaw`SET LOCAL jit = off`;
    return this.db.tx;
  }

  async overview(query: InsightQuery, principal: Principal): Promise<InsightOverview> {
    const tx = await this.tx();
    const cities = citiesInView(principal, query.cityId);
    const period = { from: query.from, to: query.to };
    const before = previousPeriod(query.from, query.to);
    const jobs = await this.jobGroups(principal.companyId, cities, { ...period, serviceId: query.serviceId });
    const leads = await this.leadGroups(principal.companyId, cities, { ...period, serviceId: query.serviceId });
    const oldJobs = await this.jobGroups(principal.companyId, cities, { ...before, serviceId: query.serviceId });
    const oldLeads = await this.leadGroups(principal.companyId, cities, { ...before, serviceId: query.serviceId });
    const [waiting] = await tx.$queryRaw<Array<{ leads: number; late: number }>>`
      SELECT count(*)::int AS "leads", (count(*) FILTER (WHERE l."slaDueAt" < now()))::int AS "late" FROM "leads" l
      WHERE l."companyId" = ${principal.companyId}::uuid AND l."deletedAt" IS NULL AND l."status" IN ('NEW', 'ASSIGNED') AND l."firstContactAt" IS NULL
        ${inCities(Prisma.sql`l."cityId"`, cities)} ${query.serviceId ? Prisma.sql`AND l."serviceId" = ${query.serviceId}::uuid` : Prisma.empty}`;
    const cityRows = await this.cities(principal.companyId, cities);
    const services = [...new Set([...jobs, ...leads].flatMap((r) => r.serviceId ?? []))];
    const resultsFor = (j: JobGroup[], l: LeadGroup[], is: (r: { cityId: string | null; serviceId: string | null; week?: string | null }) => boolean): InsightResults => {
      const job = j.find(is);
      const lead = l.find(is);
      return {
        revenueMinor: job?.revenue ?? 0,
        collectedMinor: job?.collected ?? 0,
        jobsCompleted: job?.jobs ?? 0,
        leads: lead?.leads ?? 0,
        booked: lead?.booked ?? 0,
        medianFirstResponseMinutes: lead?.reply ?? null,
      };
    };
    const total = (r: { cityId: string | null; serviceId: string | null; week?: string | null }) => !r.cityId && !r.serviceId && !r.week;
    const byWeek: InsightOverview["byWeek"] = [];
    for (let week = weekStart(query.from); week <= query.to; week = nextWeek(week)) {
      const row = jobs.find((r) => r.week === week);
      byWeek.push({ weekStart: week, revenueMinor: row?.revenue ?? 0, collectedMinor: row?.collected ?? 0, jobsCompleted: row?.jobs ?? 0 });
    }
    const richest = (a: InsightResults, b: InsightResults) => b.revenueMinor - a.revenueMinor || b.leads - a.leads;
    return InsightOverview.parse({
      period,
      previousPeriod: before,
      current: resultsFor(jobs, leads, total),
      previous: resultsFor(oldJobs, oldLeads, total),
      unpricedJobs: jobs.find(total)?.unpriced ?? 0,
      waiting,
      byCity: cityRows.map((cityId) => ({ cityId, ...resultsFor(jobs, leads, (r) => r.cityId === cityId) })).sort(richest),
      byService: services.map((serviceId) => ({ serviceId, ...resultsFor(jobs, leads, (r) => r.serviceId === serviceId) })).sort(richest),
      byWeek,
    });
  }

  async campaigns(query: InsightQuery, principal: Principal): Promise<CampaignReport> {
    const tx = await this.tx();
    const cities = citiesInView(principal, query.cityId);
    const jobs = await tx.$queryRaw<CampaignJobs[]>`
      SELECT f."campaignId", f."channel", count(*)::int AS "jobs", coalesce(sum(f."valueMinor"), 0)::float8 AS "revenue"
      FROM (${finishedJobs(principal.companyId, cities, query)}) f GROUP BY 1, 2`;
    const leads = await tx.$queryRaw<CampaignLeads[]>`
      SELECT f."campaignId", f."channel", count(*)::int AS "leads", (count(*) FILTER (WHERE f."booked"))::int AS "booked"
      FROM (${newLeads(principal.companyId, cities, query)}) f GROUP BY 1, 2`;
    const spend = await tx.$queryRaw<Spend[]>`
      SELECT s."campaignId", sum(s."amountMinor")::float8 AS "spend", sum(s."impressions")::float8 AS "impressions", sum(s."clicks")::float8 AS "clicks"
      FROM "ad_spends" s WHERE s."companyId" = ${principal.companyId}::uuid AND s."day" >= ${query.from}::date AND s."day" <= ${query.to}::date
        ${inCities(Prisma.sql`s."cityId"`, cities)} GROUP BY 1`;
    const known = new Map(
      (await tx.campaign.findMany({ where: { companyId: principal.companyId }, select: { id: true, name: true, channel: true, cityId: true } })).map((c) => [c.id, c]),
    );
    const costs = new Map(spend.map((s) => [s.campaignId, s]));

    const rows = new Map<string, CampaignReport["rows"][number]>();
    /** A campaign the caller cannot see (another city's) is folded into its channel: nothing says it exists. */
    const row = (campaignId: string | null, channel: CampaignJobs["channel"]) => {
      const campaign = campaignId ? known.get(campaignId) : undefined;
      const key = campaign?.id ?? channel;
      const ch = campaign?.channel ?? channel;
      const noSpendReason = !AD_CHANNELS.includes(ch)
        ? ("NOT_AN_AD" as const)
        : !campaign
          ? ("NO_CAMPAIGN" as const)
          : cities && !(campaign.cityId && cities.includes(campaign.cityId))
            ? ("SHARED" as const)
            : query.serviceId
              ? ("BY_SERVICE" as const)
              : null;
      let found = rows.get(key);
      if (!found) {
        const cost = campaign ? costs.get(campaign.id) : undefined;
        const shown = noSpendReason === null;
        found = {
          campaignId: campaign?.id ?? null,
          name: campaign?.name ?? null,
          channel: ch,
          cityId: campaign?.cityId ?? null,
          leads: 0,
          booked: 0,
          jobsCompleted: 0,
          revenueMinor: 0,
          spendMinor: shown ? (cost?.spend ?? 0) : null,
          noSpendReason,
          impressions: shown ? (cost?.impressions ?? 0) : null,
          clicks: shown ? (cost?.clicks ?? 0) : null,
        };
        rows.set(key, found);
      }
      return found;
    };
    for (const j of jobs) {
      const r = row(j.campaignId, j.channel);
      r.jobsCompleted += j.jobs;
      r.revenueMinor += j.revenue;
    }
    for (const l of leads) {
      const r = row(l.campaignId, l.channel);
      r.leads += l.leads;
      r.booked += l.booked;
    }
    // An ad that cost money and brought nobody is the one the owner most needs to see.
    for (const s of spend) {
      const campaign = known.get(s.campaignId);
      if (campaign && s.spend > 0) row(campaign.id, campaign.channel);
    }
    const all = [...rows.values()].sort((a, b) => b.revenueMinor - a.revenueMinor || b.leads - a.leads || (b.spendMinor ?? 0) - (a.spendMinor ?? 0));
    const priced = all.filter((r) => r.spendMinor !== null);
    return CampaignReport.parse({
      period: { from: query.from, to: query.to },
      rows: all,
      totals: { spendMinor: sum(priced, (r) => r.spendMinor ?? 0), adRevenueMinor: sum(priced, (r) => r.revenueMinor), adLeads: sum(priced, (r) => r.leads), adBooked: sum(priced, (r) => r.booked) },
    });
  }

  async operations(query: InsightQuery, principal: Principal): Promise<OperationsReport> {
    const tx = await this.tx();
    const cities = citiesInView(principal, query.cityId);
    const jobs = await tx.$queryRaw<Array<{ cityId: string; planned: number; cancelled: number; started: number; onTime: number }>>`
      SELECT p."cityId", count(*)::int AS "planned", (count(*) FILTER (WHERE p."cancelled"))::int AS "cancelled",
             (count(*) FILTER (WHERE p."started"))::int AS "started", (count(*) FILTER (WHERE p."onTime"))::int AS "onTime"
      FROM (${plannedJobs(principal.companyId, cities, query, ON_TIME_GRACE_MINUTES)}) p GROUP BY 1`;
    const leads = await tx.$queryRaw<Array<{ cityId: string; leads: number; late: number }>>`
      SELECT f."cityId", count(*)::int AS "leads", (count(*) FILTER (WHERE f."late"))::int AS "late"
      FROM (${newLeads(principal.companyId, cities, query)}) f GROUP BY 1`;
    const byCity = (await this.cities(principal.companyId, cities)).map((cityId) => {
      const j = jobs.find((r) => r.cityId === cityId);
      const l = leads.find((r) => r.cityId === cityId);
      return { cityId, jobsPlanned: j?.planned ?? 0, jobsCancelled: j?.cancelled ?? 0, jobsStarted: j?.started ?? 0, jobsStartedOnTime: j?.onTime ?? 0, leads: l?.leads ?? 0, slaBreaches: l?.late ?? 0 };
    });
    return OperationsReport.parse({
      period: { from: query.from, to: query.to },
      jobsPlanned: sum(byCity, (c) => c.jobsPlanned),
      jobsCancelled: sum(byCity, (c) => c.jobsCancelled),
      jobsStarted: sum(byCity, (c) => c.jobsStarted),
      jobsStartedOnTime: sum(byCity, (c) => c.jobsStartedOnTime),
      leads: sum(byCity, (c) => c.leads),
      slaBreaches: sum(byCity, (c) => c.slaBreaches),
      byCity,
      crew: await this.crew(query, principal, cities),
    });
  }

  async money(query: MoneyInsightQuery, principal: Principal, now = new Date()): Promise<MoneyReport> {
    const tx = await this.tx();
    const cities = citiesInView(principal, query.cityId);
    const owed = await tx.$queryRaw<Array<{ cityId: string; due: string | null; amount: number; invoices: number }>>`
      SELECT i."cityId", ((i."dueAt" AT TIME ZONE ${REPORT_TIME_ZONE})::date)::text AS "due", sum(i."totalMinor"::bigint - i."paidMinor")::float8 AS "amount", count(*)::int AS "invoices"
      FROM "invoices" i WHERE i."companyId" = ${principal.companyId}::uuid AND i."status" IN ('SENT', 'PART_PAID') AND i."totalMinor" > i."paidMinor"
        ${inCities(Prisma.sql`i."cityId"`, cities)} GROUP BY 1, 2`;
    const pay = await tx.$queryRaw<Array<{ cityId: string; amount: number; people: number }>>`
      SELECT s."cityId", sum(s."payoutMinor")::float8 AS "amount", count(*)::int AS "people"
      FROM "pay_statements" s WHERE s."companyId" = ${principal.companyId}::uuid AND s."status" = 'APPROVED' AND s."payoutMinor" > 0
        ${inCities(Prisma.sql`s."cityId"`, cities)} GROUP BY 1`;
    const today = new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
    const rows = owed.map((r) => ({ ...r, bucket: ageingBucket(r.due, today) }));
    return MoneyReport.parse({
      asOf: now.toISOString(),
      outstandingMinor: sum(rows, (r) => r.amount),
      invoicesOutstanding: sum(rows, (r) => r.invoices),
      ageing: AgeingBucket.options.map((bucket) => {
        const mine = rows.filter((r) => r.bucket === bucket);
        return { bucket, amountMinor: sum(mine, (r) => r.amount), invoices: sum(mine, (r) => r.invoices) };
      }),
      byCity: (await this.cities(principal.companyId, cities)).map((cityId) => {
        const mine = rows.filter((r) => r.cityId === cityId);
        return {
          cityId,
          outstandingMinor: sum(mine, (r) => r.amount),
          overdueMinor: sum(mine.filter((r) => r.bucket !== "NOT_DUE"), (r) => r.amount),
          payoutsDueMinor: pay.find((p) => p.cityId === cityId)?.amount ?? 0,
        };
      }),
      payoutsDueMinor: sum(pay, (p) => p.amount),
      payoutsDue: sum(pay, (p) => p.people),
    });
  }

  /** The total, each city, each service and each week, in one scan. */
  private jobGroups(companyId: string, cities: string[] | null, q: { from: string; to: string; serviceId?: string | undefined }) {
    return this.db.tx.$queryRaw<JobGroup[]>`
      SELECT w."cityId", w."serviceId", w."week"::text AS "week", count(*)::int AS "jobs", (count(*) FILTER (WHERE w."valueMinor" IS NULL))::int AS "unpriced",
             coalesce(sum(w."valueMinor"), 0)::float8 AS "revenue", coalesce(sum(w."collectedMinor"), 0)::float8 AS "collected"
      FROM (SELECT f.*, date_trunc('week', f."day")::date AS "week" FROM (${finishedJobs(companyId, cities, q)}) f) w
      GROUP BY GROUPING SETS ((), (w."cityId"), (w."serviceId"), (w."week"))`;
  }

  private leadGroups(companyId: string, cities: string[] | null, q: { from: string; to: string; serviceId?: string | undefined }) {
    return this.db.tx.$queryRaw<LeadGroup[]>`
      SELECT f."cityId", f."serviceId", count(*)::int AS "leads", (count(*) FILTER (WHERE f."booked"))::int AS "booked",
             percentile_cont(0.5) WITHIN GROUP (ORDER BY greatest(f."replyMinutes", 0)) FILTER (WHERE f."replyMinutes" IS NOT NULL) AS "reply"
      FROM (${newLeads(companyId, cities, q)}) f GROUP BY GROUPING SETS ((), (f."cityId"), (f."serviceId"))`;
  }

  private async cities(companyId: string, cities: string[] | null): Promise<string[]> {
    const rows = await this.db.tx.city.findMany({ where: { companyId, ...(cities ? { id: { in: cities } } : {}) }, orderBy: { name: "asc" }, select: { id: true } });
    return rows.map((r) => r.id);
  }

  private async crew(query: InsightQuery, principal: Principal, cities: string[] | null): Promise<OperationsReport["crew"]> {
    const tx = this.db.tx;
    const { gte, lt } = periodInstants(query.from, query.to);
    const people = await tx.user.findMany({
      where: { companyId: principal.companyId, active: true, deletedAt: null, role: { in: ["STAFF", "SUBCONTRACTOR"] }, cities: { some: cities ? { cityId: { in: cities } } : {} } },
      select: { id: true, name: true, workingHours: true },
    });
    if (people.length === 0) return [];
    const ids = people.map((p) => p.id);
    const booked = await tx.$queryRaw<Array<{ userId: string; minutes: number }>>`
      SELECT a."userId", round(sum(extract(epoch FROM least(j."scheduledEnd", ${lt}::timestamptz) - greatest(j."scheduledStart", ${gte}::timestamptz))) / 60)::float8 AS "minutes"
      FROM "jobs" j JOIN "job_assignments" a ON a."jobId" = j."id"
      WHERE j."companyId" = ${principal.companyId}::uuid AND j."deletedAt" IS NULL AND j."status" <> 'CANCELLED'
        AND j."scheduledStart" < ${lt}::timestamptz AND j."scheduledStart" > ${gte}::timestamptz - interval '1 day' AND j."scheduledEnd" > ${gte}::timestamptz
        AND a."userId" = ANY(${ids}::uuid[]) ${inCities(Prisma.sql`j."cityId"`, cities)} GROUP BY 1`;
    const within = { userId: { in: ids }, startsAt: { lt: new Date(lt) }, endsAt: { gt: new Date(gte) } };
    const extra = await tx.availabilityWindow.findMany({ where: within, select: { userId: true, startsAt: true, endsAt: true } });
    const off = await tx.timeOff.findMany({ where: { ...within, status: "APPROVED" }, select: { userId: true, startsAt: true, endsAt: true } });
    const ranges = (rows: typeof extra, userId: string) => rows.filter((r) => r.userId === userId).map((r) => [r.startsAt.getTime(), r.endsAt.getTime()] as const);
    return people
      .map((p) => ({
        userId: p.id,
        name: p.name,
        bookedMinutes: booked.find((b) => b.userId === p.id)?.minutes ?? 0,
        availableMinutes: availableMinutes(parseWorkingHours(p.workingHours), ranges(extra, p.id), ranges(off, p.id), Date.parse(gte), Date.parse(lt)),
      }))
      .sort((a, b) => b.bookedMinutes / (b.availableMinutes || 1) - a.bookedMinutes / (a.availableMinutes || 1) || a.name.localeCompare(b.name));
  }
}
