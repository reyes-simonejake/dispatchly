import type { Money } from "@/api/types";

// Currency is provisional: SPEC §10 leaves country and currency open.
const money = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });
const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long" });
const relative = new Intl.RelativeTimeFormat("en-GB", { numeric: "auto" });

/** Money is integer minor units; this is the only place it becomes a decimal. */
export const formatMoney = (minor: Money) => money.format(minor / 100);

const moneyCompact = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", notation: "compact", maximumFractionDigits: 1 });
/** For KPI tiles: £1,284 stays exact, £12,940 becomes £12.9K so tiles never overflow. */
export const formatMoneyKpi = (minor: Money) => (Math.abs(minor) >= 1_000_000 ? moneyCompact : money).format(minor / 100);
export const formatTime = (iso: string) => time.format(new Date(iso));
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
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}
