/** The dashboard period. Days are Philippine calendar days (docs/INSIGHTS.md section 2), whatever the browser's time zone. */
import { daysInPeriod, InsightQuery } from "@dispatchly/shared";

export type PeriodRange = "7d" | "30d" | "90d" | "month" | "custom";

export const PERIOD_OPTIONS: Array<{ value: PeriodRange; label: string }> = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
  { value: "month", label: "This month" },
  { value: "custom", label: "Dates" },
];

export interface Period {
  range: PeriodRange;
  from: string;
  to: string;
  /** "last 30 days", as it reads after "in the". */
  label: string;
  /** What the previous period is called, as it reads after "than". */
  previousLabel: string;
}

const DAY = 86_400_000;

/** Today in the Philippines (UTC+8, no daylight saving) as YYYY-MM-DD. */
export const reportToday = (now: number) => new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);

export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00.000Z`) + n * DAY).toISOString().slice(0, 10);

const dayWords = new Intl.DateTimeFormat("en-PH", { day: "numeric", month: "short", timeZone: "UTC" });
const dayWordsYear = new Intl.DateTimeFormat("en-PH", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/** "5 Dec" from "2026-12-05", never shifted by the viewer's time zone. */
export const dayLabel = (day: string) => dayWords.format(new Date(`${day}T00:00:00Z`));
export const dayLabelYear = (day: string) => dayWordsYear.format(new Date(`${day}T00:00:00Z`));
export const spanLabel = (from: string, to: string) => (from === to ? dayLabelYear(from) : `${dayLabel(from)} to ${dayLabelYear(to)}`);

const before = (n: number) => (n === 1 ? "the day before" : `the ${n} days before`);

/** Reads the period from the address. Bad or half-typed dates fall back to the last 30 days. */
export function periodFrom(params: URLSearchParams, now: number): Period {
  const today = reportToday(now);
  const raw = params.get("range");
  if (raw === "custom") {
    const from = params.get("from") ?? "";
    const to = params.get("to") ?? "";
    if (InsightQuery.safeParse({ from, to }).success) {
      return { range: "custom", from, to, label: `days from ${spanLabel(from, to)}`, previousLabel: before(daysInPeriod(from, to)) };
    }
  }
  if (raw === "7d") return { range: "7d", from: addDays(today, -6), to: today, label: "last 7 days", previousLabel: before(7) };
  if (raw === "90d") return { range: "90d", from: addDays(today, -89), to: today, label: "last 90 days", previousLabel: before(90) };
  if (raw === "month") {
    const from = `${today.slice(0, 7)}-01`;
    return { range: "month", from, to: today, label: "month so far", previousLabel: before(daysInPeriod(from, today)) };
  }
  return { range: "30d", from: addDays(today, -29), to: today, label: "last 30 days", previousLabel: before(30) };
}
