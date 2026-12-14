import type { CrewSuggestion, ScheduleCheckKind } from "@dispatchly/shared";

/** One row of app_crew_suggestion, numbers already converted (Postgres numeric and bigint arrive as Decimal or bigint). */
export interface CrewCandidate {
  userId: string;
  name: string;
  role: "STAFF" | "SUBCONTRACTOR";
  isFree: boolean;
  conflicts: ScheduleCheckKind[];
  distanceKm: number | null;
  rating: number | null;
  ratingCount: number;
  jobsThatDay: number;
}

const nullsLast = (a: number | null, b: number | null, dir: 1 | -1): number => {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return (a - b) * dir;
};

/**
 * Pure. Best first: free before busy; then nearest; then best rated; then fewest jobs that day; then name; then id (so the order is total
 * and never changes between calls). A busy person stays in the list (a manager may override) but after every free one. Same order as
 * app_crew_suggestion, so the database and the API agree.
 */
export function rankCrew<T extends CrewCandidate>(rows: readonly T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      Number(b.isFree) - Number(a.isFree) ||
      nullsLast(a.distanceKm, b.distanceKm, 1) ||
      nullsLast(a.rating, b.rating, -1) ||
      a.jobsThatDay - b.jobsThatDay ||
      a.name.localeCompare(b.name, "en") ||
      a.userId.localeCompare(b.userId),
  );
}

const CONFLICT_TEXT: Record<ScheduleCheckKind, string> = {
  DOUBLE_BOOKED: "already has another job or travel time then",
  TIME_OFF: "has approved time off",
  OUTSIDE_HOURS: "is outside working hours",
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Pure. A plain-language reason for one candidate. No pay, phone or e-mail is ever mentioned. */
export function explainCandidate(c: CrewCandidate): string {
  const parts: string[] = [];
  parts.push(c.isFree ? "Free at that time." : `Not free: ${c.conflicts.map((k) => CONFLICT_TEXT[k]).join(", ") || "has a clash"}.`);
  parts.push(c.distanceKm === null ? "No job nearby to compare distance." : `${(Math.round(c.distanceKm * 10) / 10).toFixed(1)} km from the nearest job before or after.`);
  parts.push(c.rating === null ? "Not rated yet." : `Rated ${c.rating.toFixed(1)} (${plural(c.ratingCount, "review", "reviews")}).`);
  parts.push(c.jobsThatDay === 0 ? "No other job that day." : `${plural(c.jobsThatDay, "other job", "other jobs")} that day.`);
  return parts.join(" ");
}

/** Pure. The API answer: ranked, numbered from 1, each with its explanation. */
export function toSuggestions(rows: readonly CrewCandidate[], limit: number): CrewSuggestion[] {
  return rankCrew(rows)
    .slice(0, limit)
    .map((c, i) => ({
      rank: i + 1,
      userId: c.userId,
      name: c.name,
      kind: c.role,
      isFree: c.isFree,
      conflicts: c.conflicts,
      distanceKm: c.distanceKm === null ? null : Math.round(c.distanceKm * 100) / 100,
      rating: c.rating,
      ratingCount: c.ratingCount,
      jobsThatDay: c.jobsThatDay,
      explanation: explainCandidate(c),
    }));
}
