import { z } from "zod";
import { IsoDate, IsoDateTime, safeText, Uuid } from "./common.js";
import { LeadChannel, type Role } from "./enums.js";
import { NonNegativeMoney } from "./money.js";

/**
 * Dashboards and ad results (Phase 5, docs/INSIGHTS.md). Owner: backend. Contract and pure rules.
 *
 * Every figure is defined in docs/INSIGHTS.md section 2. In short: money is before VAT and counted on the day the job was finished;
 * bookings are counted on the day the customer first asked; days are Philippine calendar days.
 */
export const INSIGHT_ROLES: readonly Role[] = ["ADMIN", "CITY_MANAGER"];
/** Ad costs are typed in or imported by the owner only. Click ids (the export) too. */
export const AD_SPEND_WRITE_ROLES: readonly Role[] = ["ADMIN"];

export const INSIGHT_MAX_DAYS = 366;
/** Days in reports are calendar days here (UTC+8, no daylight saving), whatever the browser's time zone. */
export const REPORT_TIME_ZONE = "Asia/Manila";
const REPORT_OFFSET_MS = 8 * 3_600_000;
const DAY_MS = 86_400_000;
/** A job counts as on time when it starts at most this long after its planned start. */
export const ON_TIME_GRACE_MINUTES = 15;

// ───────────────────────────── pure rules ─────────────────────────────

const dayNumber = (d: string) => Date.parse(`${d}T00:00:00.000Z`) / DAY_MS;
const dayText = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);

/** Inclusive number of days from `from` to `to`. */
export const daysInPeriod = (from: string, to: string) => dayNumber(to) - dayNumber(from) + 1;

/** The period of the same length that ends the day before `from`. */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  const start = dayNumber(from);
  return { from: dayText(start - daysInPeriod(from, to)), to: dayText(start - 1) };
}

/** The UTC instants of a period of Philippine days: [start of `from`, start of the day after `to`). */
export function periodInstants(from: string, to: string): { gte: string; lt: string } {
  const at = (n: number) => new Date(n * DAY_MS - REPORT_OFFSET_MS).toISOString();
  return { gte: at(dayNumber(from)), lt: at(dayNumber(to) + 1) };
}

/** Monday of the week a day is in. Weekly charts start on Mondays. */
export const weekStart = (day: string) => dayText(dayNumber(day) - ((dayNumber(day) + 3) % 7));

/** part / whole as 0..1, or null when there is nothing to divide by: never NaN and never a misleading 0%. */
export const ratio = (part: number, whole: number): number | null => (whole > 0 ? part / whole : null);

/** Money earned for each peso of ads. null when nothing was spent, or when the cost cannot be tied to what is being looked at. */
export const roas = (revenueMinor: number, spendMinor: number | null): number | null => (spendMinor ? revenueMinor / spendMinor : null);

/** Cost of one lead or one booking in centavos, or null (no cost known, or nothing came of it). */
export const costPerMinor = (spendMinor: number | null, count: number): number | null => (spendMinor !== null && count > 0 ? Math.round(spendMinor / count) : null);

/** How much of a job's value (before VAT) has been paid, in proportion to the invoice. Never more than the value. */
export const collectedMinor = (valueMinor: number, invoice: { totalMinor: number; paidMinor: number } | null): number =>
  !invoice || invoice.totalMinor <= 0 ? 0 : Math.round((valueMinor * Math.min(Math.max(invoice.paidMinor, 0), invoice.totalMinor)) / invoice.totalMinor);

/** Middle value; the mean of the middle two for an even count. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** How late an unpaid invoice is. Due today is not late. */
export const AgeingBucket = z.enum(["NOT_DUE", "D1_30", "D31_60", "D61_PLUS"]);
export type AgeingBucket = z.infer<typeof AgeingBucket>;
export function ageingBucket(dueDay: string | null, today: string): AgeingBucket {
  const late = dueDay === null ? 0 : dayNumber(today) - dayNumber(dueDay);
  return late <= 0 ? "NOT_DUE" : late <= 30 ? "D1_30" : late <= 60 ? "D31_60" : "D61_PLUS";
}

// ───────────────────────────── queries ─────────────────────────────

const period = { from: IsoDate, to: IsoDate };
/** A sane window of years also keeps every derived date inside what Postgres and JavaScript can hold. */
const periodOk = (q: { from: string; to: string }, ctx: z.RefinementCtx) => {
  if (q.from < "2000-01-01" || q.to > "2100-12-31") ctx.addIssue({ code: "custom", path: ["from"], message: "Pick dates between 2000 and 2100." });
  else if (q.from > q.to) ctx.addIssue({ code: "custom", path: ["from"], message: "The start date must be on or before the end date." });
  else if (daysInPeriod(q.from, q.to) > INSIGHT_MAX_DAYS) ctx.addIssue({ code: "custom", path: ["to"], message: `Pick at most ${INSIGHT_MAX_DAYS} days.` });
};

/** A `cityId` outside the caller's cities gives an empty report, like every other list. */
export const InsightQuery = z.object({ ...period, cityId: Uuid.optional(), serviceId: Uuid.optional() }).superRefine(periodOk);
export type InsightQuery = z.infer<typeof InsightQuery>;
export const MoneyInsightQuery = z.object({ cityId: Uuid.optional() });
export type MoneyInsightQuery = z.infer<typeof MoneyInsightQuery>;

// ───────────────────────────── reports ─────────────────────────────

/** A sum over many rows may pass the limit of one stored amount (MAX_MONEY_MINOR). */
const Total = z.number().int().min(0);
const Count = z.number().int().min(0);
const Period = z.object(period);

const Results = z.object({
  /** Value of the jobs finished in the period, before VAT, paid or not. */
  revenueMinor: Total,
  /** The part of it that customers have paid so far. */
  collectedMinor: Total,
  jobsCompleted: Count,
  /** People who first asked in the period... */
  leads: Count,
  /** ...and how many of those have booked since. */
  booked: Count,
  /** Minutes from asking to the first reply; people still waiting are not in it. */
  medianFirstResponseMinutes: z.number().min(0).nullable(),
});
export type InsightResults = z.infer<typeof Results>;

/** `GET /insights/overview` */
export const InsightOverview = z.object({
  period: Period,
  previousPeriod: Period,
  current: Results,
  previous: Results,
  /** Finished jobs in the period with neither an invoice nor a quote: they count as a job but add no money. */
  unpricedJobs: Count,
  /** Right now, whatever the period: waiting for a first reply, and how many of those are past their deadline. */
  waiting: z.object({ leads: Count, late: Count }),
  byCity: z.array(Results.extend({ cityId: Uuid })),
  byService: z.array(Results.extend({ serviceId: Uuid })),
  /** One row per week (Monday) touched by the period, oldest first, including weeks with nothing. Only days inside the period count. */
  byWeek: z.array(z.object({ weekStart: IsoDate, revenueMinor: Total, collectedMinor: Total, jobsCompleted: Count })).max(54),
});
export type InsightOverview = z.infer<typeof InsightOverview>;

/**
 * Why a row has no ad cost. NOT_AN_AD: a free source. SHARED: the ad runs for the whole company, and its cost cannot be split between
 * cities, so it is hidden when looking at one city (and always for a city manager). BY_SERVICE: costs are not recorded per service.
 * NO_CAMPAIGN: they came from an ad, but the link did not say which one.
 */
export const NoSpendReason = z.enum(["NOT_AN_AD", "NO_CAMPAIGN", "SHARED", "BY_SERVICE"]);
export type NoSpendReason = z.infer<typeof NoSpendReason>;

export const CampaignResult = z.object({
  /** null = no campaign: everyone who came through this channel without one. */
  campaignId: Uuid.nullable(),
  name: z.string().nullable(),
  channel: LeadChannel,
  /** null = company-wide */
  cityId: Uuid.nullable(),
  leads: Count,
  booked: Count,
  jobsCompleted: Count,
  revenueMinor: Total,
  spendMinor: Total.nullable(),
  noSpendReason: NoSpendReason.nullable(),
  impressions: Count.nullable(),
  clicks: Count.nullable(),
});
export type CampaignResult = z.infer<typeof CampaignResult>;

/** `GET /insights/campaigns`. Highest revenue first. `totals.adRevenueMinor` covers only the rows with a known cost, so the two compare. */
export const CampaignReport = z.object({
  period: Period,
  rows: z.array(CampaignResult),
  totals: z.object({ spendMinor: Total, adRevenueMinor: Total, adLeads: Count, adBooked: Count }),
});
export type CampaignReport = z.infer<typeof CampaignReport>;

/** `GET /insights/operations` */
export const OperationsReport = z.object({
  period: Period,
  /** Jobs planned to start in the period, cancelled ones included. */
  jobsPlanned: Count,
  jobsCancelled: Count,
  /** Of the jobs planned in the period that have started. */
  jobsStarted: Count,
  jobsStartedOnTime: Count,
  /** Of the people who asked in the period: nobody replied before the deadline. */
  leads: Count,
  slaBreaches: Count,
  byCity: z.array(z.object({ cityId: Uuid, jobsPlanned: Count, jobsCancelled: Count, jobsStarted: Count, jobsStartedOnTime: Count, leads: Count, slaBreaches: Count })),
  /** Active crew, busiest first, whatever the service filter. Minutes, not hours; jobs in the cities in view. `availableMinutes` 0 = no working hours set. */
  crew: z.array(z.object({ userId: Uuid, name: z.string(), bookedMinutes: Count, availableMinutes: Count })),
});
export type OperationsReport = z.infer<typeof OperationsReport>;

/** `GET /insights/money`: as of now. Amounts customers owe include VAT: it is what they have to pay. */
export const MoneyReport = z.object({
  asOf: IsoDateTime,
  outstandingMinor: Total,
  invoicesOutstanding: Count,
  ageing: z.array(z.object({ bucket: AgeingBucket, amountMinor: Total, invoices: Count })).length(4),
  byCity: z.array(z.object({ cityId: Uuid, outstandingMinor: Total, overdueMinor: Total, payoutsDueMinor: Total })),
  /** Approved pay that has not been paid out yet. */
  payoutsDueMinor: Total,
  payoutsDue: Count,
});
export type MoneyReport = z.infer<typeof MoneyReport>;

// ───────────────────────────── ad costs: import and export ─────────────────────────────

/** Fits the API's 32 KB body. A longer file is sent in parts: sending a row again only replaces it. */
export const AD_SPEND_IMPORT_MAX_ROWS = 150;

export const AdSpendRow = z.strictObject({
  /** The campaign's `utm_campaign`, as in the ad links. */
  campaign: safeText().trim().min(1).max(100),
  day: IsoDate.refine((d) => d >= "2000-01-01" && d <= "2100-12-31", "Pick a date between 2000 and 2100."),
  /** What the ad cost that day, in centavos. */
  amountMinor: NonNegativeMoney,
  impressions: z.number().int().min(0).max(2_147_483_647).default(0),
  clicks: z.number().int().min(0).max(2_147_483_647).default(0),
});
export type AdSpendRow = z.infer<typeof AdSpendRow>;

/** `POST /insights/ad-spend/import`. All rows or none. One row per campaign and day; a day already stored is replaced, not added to. */
export const ImportAdSpendInput = z.strictObject({
  rows: z
    .array(AdSpendRow)
    .min(1)
    .max(AD_SPEND_IMPORT_MAX_ROWS)
    .superRefine((rows, ctx) => {
      const seen = new Set<string>();
      rows.forEach((r, i) => {
        const key = `${r.day} ${r.campaign}`;
        if (seen.has(key)) ctx.addIssue({ code: "custom", path: [i], message: "This campaign and day is in the file twice." });
        seen.add(key);
      });
    }),
});
export type ImportAdSpendInput = z.infer<typeof ImportAdSpendInput>;
export const ImportAdSpendResult = z.object({ added: Count, replaced: Count });
export type ImportAdSpendResult = z.infer<typeof ImportAdSpendResult>;

/** `GET /insights/conversions`: paid jobs that began with an ad click, for upload to the ad platform. ADMIN only. */
export const AdPlatform = z.enum(["GOOGLE_ADS", "META_ADS"]);
export type AdPlatform = z.infer<typeof AdPlatform>;
export const ConversionExportQuery = z.object({ ...period, platform: AdPlatform }).superRefine(periodOk);
export type ConversionExportQuery = z.infer<typeof ConversionExportQuery>;
/** No name, phone, email or address: the click id is all the ad platform needs. */
export const ConversionRow = z.strictObject({ clickId: z.string(), convertedAt: IsoDateTime, valueMinor: Total, currency: z.literal("PHP"), jobReference: z.string() });
export type ConversionRow = z.infer<typeof ConversionRow>;
export const CONVERSION_EXPORT_MAX_ROWS = 5000;
