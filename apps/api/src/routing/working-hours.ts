import { z } from "zod";

export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const Interval = z.tuple([z.string().regex(HHMM), z.string().regex(HHMM)]);

/** `users.workingHours` (db contract): weekday keys to 24h wall-clock intervals in the CITY's time zone. Missing day = off. */
export const WorkingHoursSchema = z.partialRecord(z.enum(WEEKDAYS), z.array(Interval).max(8));
export type WorkingHours = z.infer<typeof WorkingHoursSchema>;

/** Pure. Parses the JSON column. Anything that does not match the contract becomes null (treated as "no schedule"). */
export function parseWorkingHours(json: unknown): WorkingHours | null {
  const r = WorkingHoursSchema.safeParse(json);
  return r.success ? r.data : null;
}

const minutesOf = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

interface LocalParts {
  year: number;
  month: number;
  day: number;
  weekday: Weekday;
  minutes: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      weekday: "short",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

const WEEKDAY_BY_SHORT: Record<string, Weekday> = { Sun: "sun", Mon: "mon", Tue: "tue", Wed: "wed", Thu: "thu", Fri: "fri", Sat: "sat" };

/** Pure. The wall-clock date, weekday and minute of day of an instant in an IANA time zone. */
export function localParts(at: Date, timeZone: string): LocalParts {
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(at).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    weekday: WEEKDAY_BY_SHORT[parts.weekday ?? ""] ?? "sun",
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/** Offset of `timeZone` from UTC at an instant, in ms (positive east of Greenwich). */
function offsetMs(at: Date, timeZone: string): number {
  const p = Object.fromEntries(formatter(timeZone).formatToParts(at).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Pure. The UTC instant of a wall-clock time in a zone (handles DST by re-checking the offset once). */
export function zonedToUtc(year: number, month: number, day: number, minutes: number, timeZone: string): Date {
  const guess = Date.UTC(year, month - 1, day, Math.floor(minutes / 60), minutes % 60);
  let utc = guess - offsetMs(new Date(guess), timeZone);
  utc = guess - offsetMs(new Date(utc), timeZone);
  return new Date(utc);
}

/**
 * Pure. Is the person on shift at this instant? `null` hours means no schedule is set: available (an unknown
 * schedule must not silently take someone out of rotation). An empty object means "never".
 */
export function isOnShift(hours: WorkingHours | null, timeZone: string, at: Date): boolean {
  if (hours === null) return true;
  const p = localParts(at, timeZone);
  return (hours[p.weekday] ?? []).some(([from, to]) => p.minutes >= minutesOf(from) && p.minutes < minutesOf(to));
}

/**
 * Pure. The first instant at or after `from` when the person is on shift: `from` itself if already on shift,
 * otherwise the start of the next interval within the next 8 days, or null when they never work.
 */
export function nextShiftStart(hours: WorkingHours | null, timeZone: string, from: Date): Date | null {
  if (hours === null || isOnShift(hours, timeZone, from)) return from;
  const start = localParts(from, timeZone);
  for (let offset = 0; offset <= 8; offset++) {
    // Walk calendar days by noon-anchored UTC arithmetic so DST never skips or repeats a day.
    const day = new Date(Date.UTC(start.year, start.month - 1, start.day + offset, 12));
    const weekday = WEEKDAYS[day.getUTCDay()]!;
    const intervals = [...(hours[weekday] ?? [])].sort((a, b) => minutesOf(a[0]) - minutesOf(b[0]));
    for (const [begin] of intervals) {
      const at = zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), minutesOf(begin), timeZone);
      if (at.getTime() >= from.getTime()) return at;
    }
  }
  return null;
}
