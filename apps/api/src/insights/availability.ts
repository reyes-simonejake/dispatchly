import { type WorkingHours, WEEKDAYS } from "../routing/working-hours.js";

const MINUTE = 60_000;
const DAY = 86_400_000;
const OFFSET = 8 * 3_600_000; // report days are UTC+8 (REPORT_TIME_ZONE has no daylight saving)
export type Range = readonly [start: number, end: number];

/** Pure. Overlapping or touching ranges joined, sorted; empty ones dropped. */
export function merge(ranges: readonly Range[]): Range[] {
  const out: Array<[number, number]> = [];
  for (const [s, e] of [...ranges].filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

const length = (ranges: readonly Range[]) => ranges.reduce((sum, [s, e]) => sum + e - s, 0);

const at = (hhmm: string) => (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))) * MINUTE;

/**
 * Pure. Minutes a person could work in [from, to): weekly shifts plus one-off extra shifts, counted once where they overlap, less approved
 * time off. No weekly schedule counts as no shifts, because "always available" would make everyone look idle.
 */
export function availableMinutes(hours: WorkingHours | null, extra: readonly Range[], off: readonly Range[], from: number, to: number): number {
  const shifts: Range[] = [...extra];
  for (let day = from; day < to; day += DAY) {
    for (const [a, b] of hours?.[WEEKDAYS[new Date(day + OFFSET).getUTCDay()]!] ?? []) shifts.push([day + at(a), day + at(b)]);
  }
  const clip = (r: Range): Range => [Math.max(r[0], from), Math.min(r[1], to)];
  const work = merge(shifts.map(clip));
  const away = merge(off.map(clip));
  // |work \ away| = |work ∪ away| − |away|
  return Math.round((length(merge([...work, ...away])) - length(away)) / MINUTE);
}
