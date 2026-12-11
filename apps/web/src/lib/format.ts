import type { Money } from "@/api/types";

/*
 * Locale and currency, in one place: Philippine peso (₱), en-PH conventions, 12-hour
 * clock. Money is integer minor units (centavos); this file is the only place it
 * becomes a decimal.
 */
const LOCALE = "en-PH";
const CURRENCY = "PHP";
/** Philippine VAT. Totals in the demo data include it. */
export const VAT_RATE = 0.12;

const money = new Intl.NumberFormat(LOCALE, { style: "currency", currency: CURRENCY });
const moneyWhole = new Intl.NumberFormat(LOCALE, { style: "currency", currency: CURRENCY, maximumFractionDigits: 0 });
const moneyCompact = new Intl.NumberFormat(LOCALE, { style: "currency", currency: CURRENCY, notation: "compact", maximumFractionDigits: 1 });
const moneyAxis = new Intl.NumberFormat(LOCALE, { style: "currency", currency: CURRENCY, notation: "compact", maximumFractionDigits: 0 });
const integer = new Intl.NumberFormat(LOCALE);
const time = new Intl.DateTimeFormat(LOCALE, { hour: "numeric", minute: "2-digit", hour12: true });
const hourOnly = new Intl.DateTimeFormat(LOCALE, { hour: "numeric", hour12: true });
const date = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "short" });
const weekday = new Intl.DateTimeFormat(LOCALE, { weekday: "long", day: "numeric", month: "long" });
const relative = new Intl.RelativeTimeFormat(LOCALE, { numeric: "auto" });
const dayMonthYear = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "short", year: "numeric" });

/** "₱1,284.50" */
export const formatMoney = (minor: Money) => money.format(minor / 100);
/** For KPI tiles: ₱1,284 stays exact, ₱12,940 becomes ₱12.9K so tiles never overflow. */
export const formatMoneyKpi = (minor: Money) => (Math.abs(minor) >= 1_000_000 ? moneyCompact : moneyWhole).format(minor / 100);
/**
 * Exact pesos and centavos until the figure gets too wide for a table cell or tile (₱10M and up),
 * then compact ("₱9.9B"). Pair it with a title or tooltip carrying `formatMoney` so nothing is lost.
 */
export const formatMoneyFit = (minor: Money) => (Math.abs(minor) >= 1_000_000_000 ? moneyCompact : money).format(minor / 100);
/** Whole pesos: "₱12,940". */
export const formatMoneyWhole = (minor: Money) => moneyWhole.format(Math.round(minor / 100));
/** Chart axes and bar labels: "₱0", "₱850", "₱13K". */
export const formatMoneyAxis = (minor: Money) => moneyAxis.format(minor / 100);
/** Plain amount for CSV export: "1284.50" (the header names the currency). */
export const moneyForCsv = (minor: Money) => (minor / 100).toFixed(2);
export const CSV_CURRENCY = "PHP";
export const formatInteger = (n: number) => integer.format(n);

/** "9:30 AM" */
export const formatTime = (iso: string) => time.format(new Date(iso));
/** "7 AM", for hour rulers. */
export const formatHour = (d: Date) => hourOnly.format(d);
/** One date format for every table: "Apr 17, 2026". */
export const formatDay = (iso: string) => dayMonthYear.format(new Date(iso));
/** One date-time format: "Apr 17, 2026, 3:45 PM". */
export const formatDateTime = (iso: string) => `${formatDay(iso)}, ${formatTime(iso)}`;
export const formatPercent = (ratio: number, digits = 0) => `${(ratio * 100).toFixed(digits)}%`;
export const formatDate = (iso: string) => date.format(new Date(iso));
export const formatWeekday = (d: Date) => weekday.format(d);

export function formatRelative(iso: string, now = Date.now()): string {
  const minutes = Math.round((Date.parse(iso) - now) / 60_000);
  if (Math.abs(minutes) < 60) return relative.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return relative.format(hours, "hour");
  return relative.format(Math.round(hours / 24), "day");
}

/** Start and end of the local day, as UTC ISO strings for the API. */
export function dayRange(day = new Date()): { from: string; to: string } {
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { from: start.toISOString(), to: end.toISOString() };
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter((part) => /^\p{L}/u.test(part))
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

const hhmm = time;
const dayShort = date;
const dayShortYear = dayMonthYear;
const weekdayShort = new Intl.DateTimeFormat(LOCALE, { weekday: "short" });
const full = new Intl.DateTimeFormat(LOCALE, { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });

/** Human duration from minutes: "42 m", "3 h 1 m", "2 d 4 h". */
export function formatDuration(totalMinutes: number): string {
  const m = Math.max(0, Math.round(Math.abs(totalMinutes)));
  if (m < 60) return `${m} m`;
  if (m < 60 * 24) {
    const h = Math.floor(m / 60);
    const rest = m % 60;
    return rest ? `${h} h ${rest} m` : `${h} h`;
  }
  const d = Math.floor(m / (60 * 24));
  const h = Math.floor((m % (60 * 24)) / 60);
  return h ? `${d} d ${h} h` : `${d} d`;
}

function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * When something happened (or will), in the words a person uses:
 * "Just now", "12 min ago", "Today, 9:29 PM", "Yesterday, 9:29 PM", "Tomorrow, 9:00 AM",
 * "Fri, 9:00 AM" within a week, then "Dec 6, 9:29 PM" (with the year if it differs).
 * `withTime: false` drops the clock: "Today", "Yesterday", "Dec 6".
 */
export function formatWhen(iso: string, now: number, withTime = true): string {
  const t = Date.parse(iso);
  const diffMin = Math.round((now - t) / 60_000);
  if (withTime && diffMin >= 0 && diffMin < 1) return "Just now";
  if (withTime && diffMin >= 1 && diffMin < 60) return `${diffMin} min ago`;
  const days = Math.round((startOfDay(t) - startOfDay(now)) / 86_400_000);
  const clock = withTime ? `, ${hhmm.format(new Date(t))}` : "";
  if (days === 0) return `Today${clock}`;
  if (days === -1) return `Yesterday${clock}`;
  if (days === 1) return `Tomorrow${clock}`;
  if (days > 1 && days < 7) return `${weekdayShort.format(new Date(t))}${clock}`;
  const sameYear = new Date(t).getFullYear() === new Date(now).getFullYear();
  return `${(sameYear ? dayShort : dayShortYear).format(new Date(t))}${clock}`;
}

/** The full timestamp, for tooltips: "Saturday, 6 December 2026 at 9:29 PM". */
export const formatFull = (iso: string) => full.format(new Date(iso));

/** A wait in words a visitor understands: "45 seconds", "5 minutes", "1 hour". Rounds up, so it is never too short. */
export function formatWait(seconds: number): string {
  const s = Math.max(1, Math.ceil(seconds));
  if (s < 60) return s === 1 ? "1 second" : `${s} seconds`;
  const m = Math.ceil(s / 60);
  if (m < 60) return m === 1 ? "1 minute" : `${m} minutes`;
  const h = Math.ceil(m / 60);
  if (h < 24) return h === 1 ? "1 hour" : `${h} hours`;
  const d = Math.ceil(h / 24);
  return d === 1 ? "1 day" : `${d} days`;
}
