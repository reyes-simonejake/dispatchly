import { describe, expect, it } from "vitest";
import { customerScopeWhere } from "../../src/customers/customers.service.js";
import { SITE_LEAD_HOURS, SITE_RETENTION_HOURS, siteVisibleJobWhere, siteWindow, type SiteWindowJob } from "../../src/jobs/site-window.js";

/**
 * SEC-40: the STAFF customer scope in the API mirrors the SEC-32 window of the database (`app_staff_customer_ids()`), so the API never
 * relies on RLS alone. The job filter is checked against `siteWindow` (the pinned rule) at every edge.
 */
const H = 3_600_000;
const now = new Date("2026-12-17T04:00:00.000Z");
const at = (hours: number, ms = 0) => new Date(now.getTime() + hours * H + ms);

type Cmp = { lte?: Date; gt?: Date; in?: string[] } | string | Date;
/** Evaluates the small subset of a Prisma JobWhereInput that `siteVisibleJobWhere` uses, on one job. */
function matches(where: Record<string, unknown>, job: SiteWindowJob): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "OR") return (cond as Record<string, unknown>[]).some((w) => matches(w, job));
    const value = job[key as keyof SiteWindowJob] as Date | string | null;
    const c = cond as Cmp;
    if (typeof c === "string") return value === c;
    if (c instanceof Date) return value instanceof Date && value.getTime() === c.getTime();
    if (c.in && !c.in.includes(value as string)) return false;
    if (c.lte && !(value instanceof Date && value.getTime() <= c.lte.getTime())) return false;
    if (c.gt && !(value instanceof Date && value.getTime() > c.gt.getTime())) return false;
    return true;
  });
}

const staff = { role: "STAFF" as const, userId: "00000000-0000-4000-8000-0000000000a1" };

describe("SEC-40: STAFF customer scope mirrors the SEC-32 window", () => {
  it("is built from the same two constants as the crew window (24h lead, 48h retention)", () => {
    expect(SITE_LEAD_HOURS).toBe(24);
    expect(SITE_RETENTION_HOURS).toBe(48);
    const w = siteVisibleJobWhere(now);
    expect(w.scheduledStart).toEqual({ lte: at(SITE_LEAD_HOURS) });
    expect(w.OR).toContainEqual({ status: { in: ["DONE", "PAID"] }, completedAt: { gt: at(-SITE_RETENTION_HOURS) } });
    expect(w.OR).toContainEqual({ status: "CANCELLED", cancelledAt: { gt: at(-SITE_RETENTION_HOURS) } });
  });

  const cases: [string, SiteWindowJob][] = [
    ["starts in 24h exactly (opens, inclusive)", { status: "SCHEDULED", scheduledStart: at(24), completedAt: null, cancelledAt: null }],
    ["starts in 24h and 1 ms", { status: "SCHEDULED", scheduledStart: at(24, 1), completedAt: null, cancelledAt: null }],
    ["starts in 3 days", { status: "SCHEDULED", scheduledStart: at(72), completedAt: null, cancelledAt: null }],
    ["in progress for 40 days", { status: "IN_PROGRESS", scheduledStart: at(-40 * 24), completedAt: null, cancelledAt: null }],
    ["DONE 47h59m ago", { status: "DONE", scheduledStart: at(-50), completedAt: at(-48, 1), cancelledAt: null }],
    ["DONE 48h ago exactly (closed, exclusive)", { status: "DONE", scheduledStart: at(-50), completedAt: at(-48), cancelledAt: null }],
    ["DONE 60 days ago", { status: "DONE", scheduledStart: at(-60 * 24 - 2), completedAt: at(-60 * 24), cancelledAt: null }],
    ["PAID 1h ago", { status: "PAID", scheduledStart: at(-3), completedAt: at(-1), cancelledAt: null }],
    ["PAID 3 days ago", { status: "PAID", scheduledStart: at(-75), completedAt: at(-72), cancelledAt: null }],
    ["CANCELLED 1h ago", { status: "CANCELLED", scheduledStart: at(5), completedAt: null, cancelledAt: at(-1) }],
    ["CANCELLED 49h ago", { status: "CANCELLED", scheduledStart: at(5), completedAt: null, cancelledAt: at(-49) }],
    ["CANCELLED 1h ago but starting in 3 days (not open yet)", { status: "CANCELLED", scheduledStart: at(72), completedAt: null, cancelledAt: at(-1) }],
    ["DONE without completedAt (fails closed)", { status: "DONE", scheduledStart: at(-3), completedAt: null, cancelledAt: null }],
    ["CANCELLED with only completedAt (wrong column, fails closed)", { status: "CANCELLED", scheduledStart: at(-3), completedAt: at(-1), cancelledAt: null }],
  ];
  it.each(cases)("job filter agrees with siteWindow: %s", (_name, job) => {
    expect(matches(siteVisibleJobWhere(now) as Record<string, unknown>, job)).toBe(siteWindow(job, now).visible);
  });

  it("the job branch of the STAFF scope carries the window; the lead branch is unchanged (not time-limited, as in the database)", () => {
    const scope = customerScopeWhere(staff, now);
    expect(scope).toEqual({
      OR: [
        { leads: { some: { assigneeId: staff.userId, deletedAt: null } } },
        { jobs: { some: { deletedAt: null, assignments: { some: { userId: staff.userId } }, ...siteVisibleJobWhere(now) } } },
      ],
    });
  });

  it("managers and admins are not narrowed here (RLS narrows them by city)", () => {
    expect(customerScopeWhere({ role: "CITY_MANAGER", userId: staff.userId }, now)).toEqual({});
    expect(customerScopeWhere({ role: "ADMIN", userId: staff.userId }, now)).toEqual({});
  });
});
