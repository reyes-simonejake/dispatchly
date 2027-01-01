/** The words and dates of the pay screens, in one place. Money is formatted by lib/format; the maths is the contract's. */
import { commissionForJobMinor, payPeriodFor, type CommissionRule, type CommissionTerms, type PayLine, type PayLineKind, type PayRunWarning } from "@dispatchly/shared";
import { formatMoney } from "./format";

/** The company's clock. Pay periods are calendar dates in the city's time zone; every demo city is in the Philippines. */
const ZONE = "Asia/Manila";
const isoDay = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
/** "2026-12-26" in the city's zone. */
export const localDay = (at: Date | number | string = Date.now()) => isoDay.format(new Date(at));
/** A date-only value, shown as that date whatever the viewer's zone. */
const utc = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-PH", { timeZone: "UTC", ...options });
const long = utc({ day: "numeric", month: "long", year: "numeric" });
const short = utc({ day: "numeric", month: "short" });
const month = utc({ month: "long" });
const at = (day: string) => new Date(`${day}T00:00:00Z`);

export const addDays = (day: string, n: number) => new Date(at(day).getTime() + n * 86_400_000).toISOString().slice(0, 10);
export const longDay = (day: string) => long.format(at(day));
export const shortDay = (day: string) => short.format(at(day));
/** "December 1–15, 2026". */
export const periodLabel = (start: string, end: string) => `${month.format(at(start))} ${at(start).getUTCDate()}–${at(end).getUTCDate()}, ${at(start).getUTCFullYear()}`;

/** The current half month and the ones before it, newest first. */
export function recentPeriods(count: number, today = localDay()) {
  const out = [payPeriodFor(today)];
  while (out.length < count) out.push(payPeriodFor(addDays((out.at(-1) as { periodStart: string }).periodStart, -1)));
  return out;
}
/** Approval opens the day after the period ends. */
export const periodHasEnded = (periodEnd: string, today = localDay()) => today > periodEnd;
export const approveFrom = (periodEnd: string) => longDay(addDays(periodEnd, 1));

/** The first moment of a chosen date, or now when the date is today (a rule may not start in the past). */
export const momentFor = (day: string, now = Date.now()) => (day === localDay(now) ? new Date(now) : new Date(`${day}T00:00:00+08:00`)).toISOString();

export const LINE_WORDS: Record<PayLineKind, string> = {
  COMMISSION: "Commission",
  REFUND_DEDUCTION: "Taken back after a customer refund",
  SUBCONTRACTOR_PAYOUT: "Agreed amount",
  CORRECTION: "Correction to an earlier payment",
  ADJUSTMENT: "Adjustment",
  BROUGHT_FORWARD: "Left over from last time",
};

/** How a commission line was worked out, for the manager checking it. */
export function basisSentence(line: Pick<PayLine, "basis">): string | null {
  const b = line.basis;
  if (!b) return null;
  const whole = `${formatMoney(b.jobCommissionMinor)} commission on ${formatMoney(b.baseMinor)}`;
  return b.sharedBy > 1 ? `${whole}, split ${b.sharedBy} ways` : whole;
}

export function warningSentence(warning: Pick<PayRunWarning, "kind" | "jobReference">, name: string): string {
  const job = warning.jobReference;
  switch (warning.kind) {
    case "NO_CREW":
      return `Nobody was on ${job} when it was finished, so nobody earns commission for it.`;
    case "NO_RULE":
      return `No commission rule covered ${job} when it was finished, so it pays no commission.`;
    case "PAYOUT_AMOUNT_MISSING":
      return `${name} has no agreed amount for ${job}. Their pay can’t be approved until you set one.`;
    case "CREW_CHANGED":
      return `${name} joined ${job} after it was first finished, so they aren’t paid for it automatically. Add an adjustment if they should be.`;
  }
}

export const termsOf = (r: Pick<CommissionRule, "kind" | "rateBps" | "flatMinor" | "tiers">): CommissionTerms =>
  r.kind === "PERCENT" ? { kind: "PERCENT", rateBps: r.rateBps ?? 0 } : r.kind === "FLAT" ? { kind: "FLAT", flatMinor: r.flatMinor ?? 0 } : { kind: "TIERED", tiers: r.tiers ?? [] };

export const percent = (rateBps: number) => `${Number((rateBps / 100).toFixed(2))}%`;

/** The headline figure of a rule: "10%", "₱250.00" or "5% to 12%". */
export function rateHeadline(terms: CommissionTerms): string {
  if (terms.kind === "PERCENT") return percent(terms.rateBps);
  if (terms.kind === "FLAT") return formatMoney(terms.flatMinor);
  const rates = terms.tiers.map((t) => t.rateBps);
  return `${percent(Math.min(...rates))} to ${percent(Math.max(...rates))}`;
}
export function rateExplained(terms: CommissionTerms): string {
  if (terms.kind === "PERCENT") return "Of the job price before VAT";
  if (terms.kind === "FLAT") return "For each job";
  return terms.tiers
    .map((t) => (t.toMinor === null ? `${percent(t.rateBps)} on anything above ${formatMoney(t.fromMinor)}` : `${percent(t.rateBps)} up to ${formatMoney(t.toMinor)}`))
    .join(", then ");
}
/** "A ₱5,000.00 job pays ₱500.00." */
export const workedExample = (terms: CommissionTerms, baseMinor = 500_000) => `A ${formatMoney(baseMinor)} job pays ${formatMoney(commissionForJobMinor(terms, baseMinor))}.`;

export const ROLE_PLURAL = { STAFF: "Cleaners", CITY_MANAGER: "City managers" } as const;

export type RuleState = "active" | "upcoming" | "ended";
export function ruleState(rule: Pick<CommissionRule, "effectiveFrom" | "effectiveTo">, now = Date.now()): RuleState {
  if (rule.effectiveTo !== null && Date.parse(rule.effectiveTo) <= now) return "ended";
  return Date.parse(rule.effectiveFrom) > now ? "upcoming" : "active";
}

/** Money with a real minus sign for what comes off. */
export const signed = (minor: number) => (minor < 0 ? `−${formatMoney(-minor)}` : formatMoney(minor));
