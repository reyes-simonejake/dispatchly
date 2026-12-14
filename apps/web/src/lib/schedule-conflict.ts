import type { ScheduleConflict } from "@dispatchly/shared";
import { ApiError } from "@/api/client";
import { formatTime } from "./format";

export interface ConflictInfo {
  conflicts: ScheduleConflict[];
  /** True when the signed-in person may repeat the request with a reason. */
  overrideAllowed: boolean;
}

/** The 409 `schedule_conflict` problem, or null for any other error. Branches on the stable code, never on text. */
export function conflictFrom(error: unknown): ConflictInfo | null {
  if (!(error instanceof ApiError) || error.status !== 409 || error.code !== "schedule_conflict") return null;
  const raw = error.extra.conflicts;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  return { conflicts: raw as ScheduleConflict[], overrideAllowed: error.extra.overrideAllowed === true };
}

const KIND: Record<ScheduleConflict["kind"], string> = {
  DOUBLE_BOOKED: "Already has a job",
  TIME_OFF: "On time off",
  OUTSIDE_HOURS: "Outside their working hours",
};
export const conflictKindLabel = (kind: ScheduleConflict["kind"]) => KIND[kind];

/** One plain sentence per clash: "Maria Santos: already has a job, 9:00 am to 11:30 am". */
export function describeConflict(c: ScheduleConflict): string {
  const what = c.kind === "DOUBLE_BOOKED" ? "already has a job" : c.kind === "TIME_OFF" ? "is on time off" : "is outside their working hours";
  return `${c.userName} ${what}, ${formatTime(c.startsAt)} to ${formatTime(c.endsAt)}`;
}

/** Clashes grouped by person, in first-seen order, so each person is named once. */
export function groupByPerson(conflicts: readonly ScheduleConflict[]): Array<{ userId: string; userName: string; items: ScheduleConflict[] }> {
  const map = new Map<string, { userId: string; userName: string; items: ScheduleConflict[] }>();
  for (const c of conflicts) {
    const row = map.get(c.userId) ?? { userId: c.userId, userName: c.userName, items: [] };
    row.items.push(c);
    map.set(c.userId, row);
  }
  return [...map.values()];
}
