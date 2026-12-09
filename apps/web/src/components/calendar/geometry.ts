import type { Job } from "@/api/types";

/*
 * One scale for the day track: 7 AM to 8 PM. Positions are percentages of the
 * 13-hour span; drag and resize work in minutes from midnight, snapped to 15.
 */
export const START_H = 7;
export const END_H = 20;
export const SPAN_H = END_H - START_H;
export const TICKS = Array.from({ length: SPAN_H + 1 }, (_, i) => START_H + i);
export const CREW_COL = "13rem";
export const LANE_H = 48;
export const LANE_GAP = 6;
export const ROW_PAD = 8;
export const SNAP = 15;
export const MIN_LEN = 15;

export const pct = (hours: number) => (hours / SPAN_H) * 100;

/** Hours since the start of the track (7 AM), clamped to the track. */
export function trackHours(iso: string, day: Date): number {
  const h = (Date.parse(iso) - day.getTime()) / 3_600_000 - START_H;
  return Math.min(SPAN_H, Math.max(0, h));
}

export const snap = (minutes: number) => Math.round(minutes / SNAP) * SNAP;
export const clampDay = (minutes: number) => Math.min(END_H * 60, Math.max(START_H * 60, minutes));
/** Minutes since midnight of `day` for an ISO time. */
export const minutesOf = (iso: string, day: Date) => Math.round((Date.parse(iso) - day.getTime()) / 60_000);
export const isoAt = (day: Date, minutes: number) => new Date(day.getTime() + minutes * 60_000).toISOString();
/** Pixel offset inside a track → minutes since midnight, snapped. */
export const minutesAtX = (x: number, width: number) => clampDay(snap(START_H * 60 + (x / width) * SPAN_H * 60));

/**
 * Overlapping jobs for one person go into separate lanes (stacked), so no block
 * hides another. Greedy: each job takes the first lane that is free by its start.
 */
export function assignLanes(jobs: Job[]): { lanes: number; placed: Array<{ job: Job; lane: number }> } {
  const sorted = [...jobs].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const laneEnds: number[] = [];
  const placed = sorted.map((job) => {
    const start = Date.parse(job.startsAt);
    let lane = laneEnds.findIndex((end) => end <= start);
    if (lane === -1) lane = laneEnds.push(0) - 1;
    laneEnds[lane] = Date.parse(job.endsAt);
    return { job, lane };
  });
  return { lanes: Math.max(1, laneEnds.length), placed };
}

/** Jobs for the same person that overlap in time (cancelled ones don't count). */
export function clashesWith(job: Pick<Job, "id" | "assigneeId" | "startsAt" | "endsAt">, all: Job[]): Job[] {
  const s = Date.parse(job.startsAt);
  const e = Date.parse(job.endsAt);
  return all.filter((o) => o.id !== job.id && o.status !== "CANCELLED" && o.assigneeId === job.assigneeId && Date.parse(o.startsAt) < e && Date.parse(o.endsAt) > s);
}

export const TONE: Record<Job["status"], string> = {
  IN_PROGRESS: "bg-ink text-ink-foreground shadow-(--shadow-ink)",
  SCHEDULED: "bg-card text-foreground ring-1 ring-inset ring-border transition-colors hover:bg-accent-soft hover:ring-(--edge-hover)",
  DONE: "bg-muted text-muted-foreground",
  PAID: "bg-muted text-muted-foreground",
  CANCELLED: "border border-dashed border-muted-foreground/50 bg-transparent text-muted-foreground",
};
