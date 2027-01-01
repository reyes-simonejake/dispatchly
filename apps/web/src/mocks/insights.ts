/**
 * Demo versions of the report endpoints (docs/INSIGHTS.md): the contract's shapes, worked out from the demo records with
 * the shared pure helpers, under the same access rules. A city manager never gets another city, nor the cost of a
 * company-wide ad. Totals agree across screens because every report reads the same facts (insights-data.ts).
 */
import {
  AD_SPEND_WRITE_ROLES,
  ageingBucket,
  AgeingBucket,
  AdPlatform,
  collectedMinor,
  CONVERSION_EXPORT_MAX_ROWS,
  ConversionExportQuery,
  ImportAdSpendInput,
  INSIGHT_ROLES,
  InsightQuery,
  median,
  ON_TIME_GRACE_MINUTES,
  periodInstants,
  previousPeriod,
  statementTotals,
  weekStart,
  type CampaignReport,
  type CampaignResult,
  type ConversionRow,
  type InsightOverview,
  type InsightResults,
  type MoneyReport,
  type NoSpendReason,
  type OperationsReport,
} from "@dispatchly/shared";
import { http, HttpResponse } from "msw";
import { addDays, reportToday } from "@/lib/insight-period";
import { getDb } from "./db";
import { type Ctx, guarded } from "./guard";
import { adSpend, CAMPAIGNS, clickId, type JobFact, jobFacts, leadSource, saveSpend, type Source } from "./insights-data";
import { getPay } from "./pay-engine";
import { getP3 } from "./phase3-data";

const AD_CHANNELS: ReadonlyArray<Source["channel"]> = ["GOOGLE_ADS", "META_ADS"];

/** What a report covers: the caller's cities, narrowed by the filters. */
interface View {
  cityIds: ReadonlySet<string>;
  serviceId: string | null;
  /** Looking at one city, whether by choice or because the caller only has one. */
  oneCity: boolean;
  empty: boolean;
}

function viewOf(ctx: Ctx, params: URLSearchParams): View {
  const asked = params.get("cityId");
  const own = ctx.persona.cityId;
  const allowed = getDb()
    .cities.map((c) => c.id)
    .filter((id) => own === null || id === own);
  // A city outside the caller's own gives an empty report, like every other list.
  const cityIds = new Set(ctx.scenario === "empty" ? [] : asked ? allowed.filter((id) => id === asked) : allowed);
  return { cityIds, serviceId: params.get("serviceId"), oneCity: own !== null || asked !== null, empty: ctx.scenario === "empty" };
}

const invalid = (status: number, code: string, detail: string, errors: Array<{ path: string; message: string }> = []) =>
  HttpResponse.json({ status, title: detail, detail, code, errors }, { status });

function periodOf(params: URLSearchParams) {
  const parsed = InsightQuery.safeParse({ from: params.get("from"), to: params.get("to") });
  return parsed.success ? { from: parsed.data.from, to: parsed.data.to } : null;
}

const within = (period: { from: string; to: string }) => {
  const { gte, lt } = periodInstants(period.from, period.to);
  return (iso: string | null): boolean => iso !== null && iso >= gte && iso < lt;
};

const inView = <T extends { cityId: string; serviceId: string }>(view: View, rows: T[]) =>
  rows.filter((r) => view.cityIds.has(r.cityId) && (view.serviceId === null || r.serviceId === view.serviceId));

const leadsOf = (view: View) => inView(view, getDb().leads);
const jobsOf = (view: View) => inView(view, jobFacts());
type DemoLead = ReturnType<typeof leadsOf>[number];

const sum = <T>(rows: T[], of: (row: T) => number) => rows.reduce((total, r) => total + of(r), 0);

function results(jobs: JobFact[], leads: DemoLead[], period: { from: string; to: string }): InsightResults & { unpriced: number } {
  const inPeriod = within(period);
  const done = jobs.filter((j) => (j.status === "DONE" || j.status === "PAID") && inPeriod(j.completedAt));
  const asked = leads.filter((l) => inPeriod(l.createdAt));
  return {
    revenueMinor: sum(done, (j) => j.valueMinor ?? 0),
    collectedMinor: sum(done, (j) => collectedMinor(j.valueMinor ?? 0, j.invoice)),
    jobsCompleted: done.length,
    leads: asked.length,
    booked: asked.filter((l) => l.status === "BOOKED").length,
    medianFirstResponseMinutes: median(asked.flatMap((l) => (l.firstReplyAt ? [Math.max(0, Math.round((Date.parse(l.firstReplyAt) - Date.parse(l.createdAt)) / 60_000))] : []))),
    unpriced: done.filter((j) => j.valueMinor === null).length,
  };
}

const bare = ({ unpriced: _unpriced, ...rest }: InsightResults & { unpriced: number }): InsightResults => rest;
const best = (a: InsightResults, b: InsightResults) => b.revenueMinor - a.revenueMinor || b.leads - a.leads;
const happened = (r: InsightResults) => r.jobsCompleted > 0 || r.leads > 0;

function overview(view: View, period: { from: string; to: string }, now: number): InsightOverview {
  const jobs = jobsOf(view);
  const leads = leadsOf(view);
  const previous = previousPeriod(period.from, period.to);
  const current = results(jobs, leads, period);
  const waiting = leads.filter((l) => (l.status === "NEW" || l.status === "ASSIGNED") && !l.firstReplyAt);
  const weeks: string[] = [];
  for (let w = weekStart(period.from); w <= period.to; w = addDays(w, 7)) weeks.push(w);
  return {
    period,
    previousPeriod: previous,
    current: bare(current),
    previous: bare(results(jobs, leads, previous)),
    unpricedJobs: current.unpriced,
    waiting: { leads: waiting.length, late: waiting.filter((l) => Date.parse(l.slaDueAt) < now).length },
    byCity: [...view.cityIds].map((cityId) => ({ cityId, ...bare(results(jobs.filter((j) => j.cityId === cityId), leads.filter((l) => l.cityId === cityId), period)) })).sort(best),
    byService: getDb()
      .services.map(({ id: serviceId }) => ({ serviceId, ...bare(results(jobs.filter((j) => j.serviceId === serviceId), leads.filter((l) => l.serviceId === serviceId), period)) }))
      .filter(happened)
      .sort(best),
    byWeek: weeks.map((monday) => {
      const days = { from: monday < period.from ? period.from : monday, to: addDays(monday, 6) > period.to ? period.to : addDays(monday, 6) };
      const week = results(jobs, [], days);
      return { weekStart: monday, revenueMinor: week.revenueMinor, collectedMinor: week.collectedMinor, jobsCompleted: week.jobsCompleted };
    }),
  };
}

function campaigns(view: View, period: { from: string; to: string }): CampaignReport {
  const inPeriod = within(period);
  const leads = leadsOf(view)
    .filter((l) => inPeriod(l.createdAt))
    .map((l) => ({ booked: l.status === "BOOKED", source: leadSource(l.source, l.cityId) }));
  const jobs = jobsOf(view).filter((j) => (j.status === "DONE" || j.status === "PAID") && inPeriod(j.completedAt));
  const spend = view.empty ? [] : adSpend().filter((s) => s.day >= period.from && s.day <= period.to);

  const key = (s: Source) => s.campaignId ?? s.channel;
  const sources = new Map<string, Source>();
  for (const x of [...leads, ...jobs]) sources.set(key(x.source), x.source);
  if (!view.empty && view.cityIds.size > 0) for (const c of CAMPAIGNS) if (spend.some((s) => s.campaignId === c.id)) sources.set(c.id, { channel: c.channel, campaignId: c.id });

  const rows = [...sources.entries()].flatMap(([id, source]): CampaignResult[] => {
    const campaign = CAMPAIGNS.find((c) => c.id === source.campaignId);
    const asked = leads.filter((l) => key(l.source) === id);
    const done = jobs.filter((j) => key(j.source) === id);
    const costs = spend.filter((s) => s.campaignId === source.campaignId);
    const reason: NoSpendReason | null = !AD_CHANNELS.includes(source.channel)
      ? "NOT_AN_AD"
      : !campaign
        ? "NO_CAMPAIGN"
        : campaign.cityId === null && view.oneCity
          ? "SHARED"
          : view.serviceId !== null
            ? "BY_SERVICE"
            : null;
    // Another city's own ad is not part of this view, and a hidden cost alone is no reason to list an ad.
    const ownElsewhere = campaign?.cityId ? !view.cityIds.has(campaign.cityId) : false;
    if (asked.length === 0 && done.length === 0 && (reason !== null || ownElsewhere || !costs.some((c) => c.amountMinor > 0))) return [];
    const known = reason === null;
    return [
      {
        campaignId: campaign?.id ?? null,
        name: campaign?.name ?? null,
        channel: source.channel,
        cityId: campaign?.cityId ?? null,
        leads: asked.length,
        booked: asked.filter((l) => l.booked).length,
        jobsCompleted: done.length,
        revenueMinor: sum(done, (j) => j.valueMinor ?? 0),
        spendMinor: known ? sum(costs, (s) => s.amountMinor) : null,
        noSpendReason: reason,
        impressions: known ? sum(costs, (s) => s.impressions) : null,
        clicks: known ? sum(costs, (s) => s.clicks) : null,
      },
    ];
  });
  rows.sort((a, b) => b.revenueMinor - a.revenueMinor || b.leads - a.leads || (b.spendMinor ?? 0) - (a.spendMinor ?? 0));
  const costed = rows.filter((r) => r.spendMinor !== null);
  return {
    period,
    rows,
    totals: {
      spendMinor: sum(costed, (r) => r.spendMinor ?? 0),
      adRevenueMinor: sum(costed, (r) => r.revenueMinor),
      adLeads: sum(costed, (r) => r.leads),
      adBooked: sum(costed, (r) => r.booked),
    },
  };
}

/** Minutes of [start, end) that fall inside the period. */
function minutesInside(startsAt: string, endsAt: string, period: { from: string; to: string }): number {
  const { gte, lt } = periodInstants(period.from, period.to);
  return Math.max(0, Math.round((Math.min(Date.parse(endsAt), Date.parse(lt)) - Math.max(Date.parse(startsAt), Date.parse(gte))) / 60_000));
}

function operations(view: View, period: { from: string; to: string }, now: number): OperationsReport {
  const inPeriod = within(period);
  const planned = jobsOf(view).filter((j) => inPeriod(j.plannedAt));
  const asked = leadsOf(view).filter((l) => inPeriod(l.createdAt));
  const late = (l: DemoLead) =>
    !!l.breachedAt || (l.firstReplyAt ? Date.parse(l.firstReplyAt) > Date.parse(l.slaDueAt) : (l.status === "NEW" || l.status === "ASSIGNED") && now > Date.parse(l.slaDueAt));
  const count = (jobs: JobFact[], leads: DemoLead[]) => {
    const started = jobs.filter((j) => j.startedAt !== null);
    return {
      jobsPlanned: jobs.length,
      jobsCancelled: jobs.filter((j) => j.status === "CANCELLED").length,
      jobsStarted: started.length,
      jobsStartedOnTime: started.filter((j) => Date.parse(j.startedAt as string) - Date.parse(j.plannedAt) <= ON_TIME_GRACE_MINUTES * 60_000).length,
      leads: leads.length,
      slaBreaches: leads.filter(late).length,
    };
  };
  const days = (Date.parse(period.to) - Date.parse(period.from)) / 86_400_000 + 1;
  // How busy someone is counts all their cleanings, whatever service the page is filtered to.
  const everyJob = jobFacts().filter((j) => j.status !== "CANCELLED" && view.cityIds.has(j.cityId));
  const crew = (view.empty ? [] : getDb().staff)
    .filter((s) => s.kind !== "CITY_MANAGER" && s.active && view.cityIds.has(s.cityId))
    .map((s) => {
      const perDay = (s.weeklyHours / 5) * 60;
      const off = sum(
        getP3().timeOff.filter((t) => t.userId === s.id),
        (t) => Math.min(minutesInside(t.startsAt, t.endsAt, period), perDay),
      );
      return {
        userId: s.id,
        name: s.name,
        bookedMinutes: sum(everyJob.filter((j) => j.crewIds.includes(s.id)), (j) => minutesInside(j.plannedAt, j.endsAt, period)),
        availableMinutes: Math.max(0, Math.round((s.weeklyHours * 60 * days) / 7 - off)),
      };
    })
    .sort((a, b) => b.bookedMinutes / (b.availableMinutes || 1) - a.bookedMinutes / (a.availableMinutes || 1) || a.name.localeCompare(b.name));
  return {
    period,
    ...count(planned, asked),
    byCity: [...view.cityIds].map((cityId) => ({ cityId, ...count(planned.filter((j) => j.cityId === cityId), asked.filter((l) => l.cityId === cityId)) })),
    crew,
  };
}

function moneyOwed(view: View, now: number): MoneyReport {
  const today = reportToday(now);
  const invoices = (view.empty ? [] : getDb().invoices)
    .filter((i) => (i.status === "SENT" || i.status === "PART_PAID") && view.cityIds.has(i.cityId) && i.totalMinor > i.paidMinor)
    .map((i) => ({ cityId: i.cityId, owed: i.totalMinor - i.paidMinor, bucket: ageingBucket(i.dueAt ? reportToday(Date.parse(i.dueAt)) : null, today) }));
  const pay = view.empty ? null : getPay();
  const payouts = (pay?.statements ?? [])
    .filter((s) => s.status === "APPROVED")
    .flatMap((s) => {
      const run = pay?.runs.find((r) => r.id === s.payRunId);
      if (!run || !view.cityIds.has(run.cityId)) return [];
      const amount = statementTotals((pay?.lines ?? []).filter((l) => l.statementId === s.id).map((l) => l.amountMinor)).payoutMinor;
      return amount > 0 ? [{ cityId: run.cityId, amount }] : [];
    });
  return {
    asOf: new Date(now).toISOString(),
    outstandingMinor: sum(invoices, (i) => i.owed),
    invoicesOutstanding: invoices.length,
    ageing: AgeingBucket.options.map((bucket) => {
      const rows = invoices.filter((i) => i.bucket === bucket);
      return { bucket, amountMinor: sum(rows, (i) => i.owed), invoices: rows.length };
    }),
    byCity: [...view.cityIds].map((cityId) => {
      const mine = invoices.filter((i) => i.cityId === cityId);
      return {
        cityId,
        outstandingMinor: sum(mine, (i) => i.owed),
        overdueMinor: sum(mine.filter((i) => i.bucket !== "NOT_DUE"), (i) => i.owed),
        payoutsDueMinor: sum(payouts.filter((p) => p.cityId === cityId), (p) => p.amount),
      };
    }),
    payoutsDueMinor: sum(payouts, (p) => p.amount),
    payoutsDue: payouts.length,
  };
}

function conversions(view: View, period: { from: string; to: string }, platform: AdPlatform): ConversionRow[] {
  const inPeriod = within(period);
  return jobsOf(view)
    .filter((j) => j.status === "PAID" && inPeriod(j.completedAt) && j.source.channel === platform)
    .map((j) => ({ clickId: clickId(platform, j.id) as string, convertedAt: j.completedAt as string, valueMinor: j.valueMinor ?? 0, currency: "PHP" as const, jobReference: j.reference }))
    .sort((a, b) => a.convertedAt.localeCompare(b.convertedAt));
}

type Role = Ctx["persona"]["role"];
const READ = [...INSIGHT_ROLES] as Role[];
const WRITE = [...AD_SPEND_WRITE_ROLES] as Role[];

/** A report over a period: checks the dates the way the API does. */
function report<T>(build: (view: View, period: { from: string; to: string }, now: number) => T) {
  return guarded(READ, (ctx, request) => {
    const params = new URL(request.url).searchParams;
    const period = periodOf(params);
    if (!period) return invalid(400, "validation_failed", "Check the dates.");
    return HttpResponse.json(build(viewOf(ctx, params), period, Date.now()) as object);
  });
}

export const insightHandlers = [
  http.get("/api/v1/insights/overview", report(overview)),
  http.get("/api/v1/insights/campaigns", report(campaigns)),
  http.get("/api/v1/insights/operations", report(operations)),
  http.get(
    "/api/v1/insights/money",
    guarded(READ, (ctx, request) => HttpResponse.json(moneyOwed(viewOf(ctx, new URL(request.url).searchParams), Date.now()))),
  ),
  http.post(
    "/api/v1/insights/ad-spend/import",
    guarded(WRITE, async (_ctx, request) => {
      const parsed = ImportAdSpendInput.safeParse(await request.json().catch(() => null));
      if (!parsed.success)
        return invalid(400, "validation_failed", "Check the file.", parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
      const rows = parsed.data.rows.map((r) => ({ row: r, campaign: CAMPAIGNS.find((c) => c.utm === r.campaign) }));
      const refused = (code: string, bad: (x: (typeof rows)[number]) => boolean, message: string) => {
        const errors = rows.flatMap((x, i) => (bad(x) ? [{ path: `rows.${i}.campaign`, message }] : []));
        return errors.length ? invalid(422, code, message, errors.slice(0, 100)) : null;
      };
      const refusal =
        refused("campaign_unknown", (x) => !x.campaign, "We don’t know this campaign name.") ??
        refused("campaign_not_an_ad", (x) => !!x.campaign && !AD_CHANNELS.includes(x.campaign.channel), "This is not a paid ad, so it has no cost.");
      if (refusal) return refusal;
      return HttpResponse.json(saveSpend(rows.map(({ row, campaign }) => ({ campaignId: campaign!.id, day: row.day, amountMinor: row.amountMinor, impressions: row.impressions, clicks: row.clicks }))));
    }),
  ),
  http.get(
    "/api/v1/insights/conversions",
    guarded(WRITE, (ctx, request) => {
      const params = new URL(request.url).searchParams;
      const parsed = ConversionExportQuery.safeParse({ from: params.get("from"), to: params.get("to"), platform: params.get("platform") });
      if (!parsed.success) return invalid(400, "validation_failed", "Check the dates.");
      const rows = conversions(viewOf(ctx, params), parsed.data, parsed.data.platform);
      if (rows.length > CONVERSION_EXPORT_MAX_ROWS) return invalid(422, "export_too_large", "Choose a shorter period.");
      return HttpResponse.json(rows);
    }),
  ),
];
