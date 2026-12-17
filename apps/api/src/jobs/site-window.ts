/**
 * SEC-32: when a crew member (STAFF, SUBCONTRACTOR) may see a job's site (address lines, postcode, coordinates, contact name, access notes).
 *
 * The database is the source of truth: `job_site_lead_time()` and `job_site_retention()` in the migration `20261215000300_crew_site_window`
 * (docs: roles/db/reports/2026-12-15-sec32-address-window.md) enforce the same rule with RLS. The two numbers below MIRROR them so the API can
 * say WHEN the address appears or disappears and never relies on RLS alone to hide it. If the DB constants change, change them here and in
 * the test that pins them (test/unit/site-window.test.ts). Do not copy these numbers anywhere else.
 *
 * Rule: opens `scheduledStart - 24h` (inclusive). Open jobs (SCHEDULED, IN_PROGRESS) have no end. DONE/PAID close `completedAt + 48h`,
 * CANCELLED closes `cancelledAt + 48h` (exclusive). A closed job without its closing time fails closed.
 */
import type { Prisma } from "@prisma/client";

export const SITE_LEAD_HOURS = 24;
export const SITE_RETENTION_HOURS = 48;

const HOUR_MS = 3_600_000;

export interface SiteWindowJob {
  status: "SCHEDULED" | "IN_PROGRESS" | "DONE" | "PAID" | "CANCELLED";
  scheduledStart: Date;
  completedAt: Date | null;
  cancelledAt: Date | null;
}

export interface SiteWindow {
  visible: boolean;
  /** ISO UTC. */
  opensAt: string;
  /** ISO UTC, or null while the job is open (no end). A closed job without a closing time reports `opensAt` (already shut, fails closed). */
  closesAt: string | null;
}

/**
 * Pure. The same rule as `siteWindow`, as a Prisma filter on jobs: only jobs whose site window is open at `now`. Mirrors
 * `app_job_site_visible()` (opens inclusive, closes exclusive; a closed job without its closing time never matches).
 * Used where the API must not rely on RLS alone, e.g. the STAFF customer scope (SEC-40).
 */
export function siteVisibleJobWhere(now: Date): Prisma.JobWhereInput {
  const after = new Date(now.getTime() - SITE_RETENTION_HOURS * HOUR_MS);
  return {
    scheduledStart: { lte: new Date(now.getTime() + SITE_LEAD_HOURS * HOUR_MS) },
    OR: [
      { status: { in: ["SCHEDULED", "IN_PROGRESS"] } },
      { status: { in: ["DONE", "PAID"] }, completedAt: { gt: after } },
      { status: "CANCELLED", cancelledAt: { gt: after } },
    ],
  };
}

/** Pure. The window for one job at `now`. */
export function siteWindow(job: SiteWindowJob, now: Date): SiteWindow {
  const opens = job.scheduledStart.getTime() - SITE_LEAD_HOURS * HOUR_MS;
  const open = job.status === "SCHEDULED" || job.status === "IN_PROGRESS";
  const closedAt = job.status === "CANCELLED" ? job.cancelledAt : job.completedAt;
  let closes: number | null;
  let failedClosed = false;
  if (open) closes = null;
  else if (closedAt) closes = closedAt.getTime() + SITE_RETENTION_HOURS * HOUR_MS;
  else {
    closes = opens;
    failedClosed = true;
  }
  const visible = !failedClosed && now.getTime() >= opens && (closes === null || now.getTime() < closes);
  return { visible, opensAt: new Date(opens).toISOString(), closesAt: closes === null ? null : new Date(closes).toISOString() };
}
