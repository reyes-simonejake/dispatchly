import type { ScheduleCheckKind } from "@dispatchly/shared";
import { MAX_JOB_MINUTES } from "@dispatchly/shared";
import { localParts, type WorkingHours, WEEKDAYS } from "../routing/working-hours.js";

/**
 * Pure scheduling rules. They mirror what Postgres enforces (migration 20261214000500) so the API can explain a conflict, the unit
 * tests can pin the rules, and a parity test can prove the two agree. The DATABASE is the authority: its exclusion constraint makes a
 * double booking impossible; nothing here replaces it.
 */

const MINUTE_MS = 60_000;

/** A half-open time range [start, end). */
export interface Slot {
  start: Date;
  end: Date;
}

/** The time a person is tied up by a job: the job itself plus the city's travel buffer after it. */
export function busyWindow(job: Slot, bufferMin: number): Slot {
  return { start: job.start, end: new Date(job.end.getTime() + Math.max(0, bufferMin) * MINUTE_MS) };
}

/** Two half-open ranges overlap when each starts before the other ends (touching ranges do not overlap). */
export function overlaps(a: Slot, b: Slot): boolean {
  return a.start.getTime() < b.end.getTime() && b.start.getTime() < a.end.getTime();
}

export type SlotProblem = "end_not_after_start" | "too_long";

/** Why a requested job time is not acceptable at all, or null. */
export function slotProblem(start: Date, end: Date): SlotProblem | null {
  if (!(end.getTime() > start.getTime())) return "end_not_after_start";
  if (end.getTime() - start.getTime() > MAX_JOB_MINUTES * MINUTE_MS) return "too_long";
  return null;
}

/** The end of a job that starts at `start` and lasts `minutes`. */
export function endFromDuration(start: Date, minutes: number): Date {
  return new Date(start.getTime() + minutes * MINUTE_MS);
}

const minutesOf = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * Is the whole job inside the person's weekly working hours (in the CITY's time zone, on ONE local day), or inside one of their one-off
 * availability windows? `hours` null = no limit. Same rule as app_schedule_check (the end may touch the end of a shift).
 */
export function withinWorkingHours(hours: WorkingHours | null, timeZone: string, job: Slot, windows: readonly Slot[] = []): boolean {
  if (hours === null) return true;
  const s = localParts(job.start, timeZone);
  const e = localParts(job.end, timeZone);
  const sameDay = s.year === e.year && s.month === e.month && s.day === e.day;
  const covered = sameDay && (hours[s.weekday] ?? []).some(([from, to]) => minutesOf(from) <= s.minutes && minutesOf(to) >= e.minutes);
  if (covered) return true;
  return windows.some((w) => w.start.getTime() <= job.start.getTime() && w.end.getTime() >= job.end.getTime());
}

export interface ServiceAreaRow {
  code: string;
  /** null = the row covers every service of the city. */
  serviceId: string | null;
  active: boolean;
}

/**
 * Is a postcode inside the area a city serves for a service? Same as app_in_service_area: rows for exactly this service win over the
 * all-service rows; no rows at all = unrestricted; a code is a case-insensitive PREFIX of the postcode.
 */
export function postcodeInServiceArea(rows: readonly ServiceAreaRow[], serviceId: string, postcode: string): boolean {
  const scoped = rows.filter((r) => r.active && (r.serviceId === null || r.serviceId === serviceId));
  const specific = scoped.some((r) => r.serviceId !== null);
  const pick = scoped.filter((r) => (r.serviceId !== null) === specific);
  if (pick.length === 0) return true;
  const pc = postcode.trim().toUpperCase();
  return pick.some((r) => pc.startsWith(r.code.toUpperCase()));
}

export interface DetectedConflict {
  kind: ScheduleCheckKind;
  refId: string | null;
  start: Date;
  end: Date;
}

export interface DetectInput {
  /** The job the person would take (without the buffer). */
  job: Slot;
  bufferMin: number;
  timeZone: string;
  /** Busy windows already stored for the person (job + buffer), active assignments only. */
  assignments: ReadonlyArray<{ jobId: string; slot: Slot }>;
  /** APPROVED time off only. */
  timeOff: ReadonlyArray<{ id: string; slot: Slot }>;
  workingHours: WorkingHours | null;
  availabilityWindows?: readonly Slot[];
  /** The job being moved: its own assignment is not a clash. */
  excludeJobId?: string;
}

/** Everything standing in the way of a person taking a job, in the order the database lists it (double booked, time off, off shift). */
export function detectConflicts(input: DetectInput): DetectedConflict[] {
  const wanted = busyWindow(input.job, input.bufferMin);
  const out: DetectedConflict[] = [];
  const clashes = input.assignments
    .filter((a) => a.jobId !== input.excludeJobId && overlaps(a.slot, wanted))
    .sort((a, b) => a.slot.start.getTime() - b.slot.start.getTime());
  for (const a of clashes) out.push({ kind: "DOUBLE_BOOKED", refId: a.jobId, start: a.slot.start, end: a.slot.end });
  const off = input.timeOff.filter((t) => overlaps(t.slot, input.job)).sort((a, b) => a.slot.start.getTime() - b.slot.start.getTime());
  for (const t of off) out.push({ kind: "TIME_OFF", refId: t.id, start: t.slot.start, end: t.slot.end });
  if (!withinWorkingHours(input.workingHours, input.timeZone, input.job, input.availabilityWindows ?? [])) {
    out.push({ kind: "OUTSIDE_HOURS", refId: null, start: input.job.start, end: input.job.end });
  }
  return out;
}

/** Weekday keys, re-exported so callers need not import the routing module. */
export { WEEKDAYS };
