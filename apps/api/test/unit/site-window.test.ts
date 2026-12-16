import { describe, expect, it } from "vitest";
import { toCrewJob, type CrewAddressRow, type CrewJobRow } from "../../src/jobs/job-mapper.js";
import { SITE_LEAD_HOURS, SITE_RETENTION_HOURS, siteWindow } from "../../src/jobs/site-window.js";

const H = 3_600_000;
const start = new Date("2026-12-20T02:00:00.000Z");
const at = (ms: number) => new Date(start.getTime() + ms);

describe("SEC-32 site window (mirrors the database rule)", () => {
  // The database doc (roles/db/reports/2026-12-15-sec32-address-window.md): job_site_lead_time() = 24h, job_site_retention() = 48h.
  it("pins the two constants to the database doc", () => {
    expect(SITE_LEAD_HOURS).toBe(24);
    expect(SITE_RETENTION_HOURS).toBe(48);
  });

  const open = { status: "SCHEDULED", scheduledStart: start, completedAt: null, cancelledAt: null } as const;
  it("opens 24h before the start, inclusive", () => {
    expect(siteWindow(open, at(-24 * H - 1)).visible).toBe(false);
    expect(siteWindow(open, at(-24 * H)).visible).toBe(true);
    expect(siteWindow(open, at(-24 * H)).opensAt).toBe(at(-24 * H).toISOString());
  });
  it("an open job has no end, even weeks late", () => {
    const w = siteWindow({ ...open, status: "IN_PROGRESS" }, at(40 * 24 * H));
    expect(w).toMatchObject({ visible: true, closesAt: null });
  });
  it("DONE and PAID close 48h after completedAt, exclusive", () => {
    const done = at(2 * H);
    for (const status of ["DONE", "PAID"] as const) {
      const j = { status, scheduledStart: start, completedAt: done, cancelledAt: null };
      expect(siteWindow(j, new Date(done.getTime() + 48 * H - 1)).visible).toBe(true);
      expect(siteWindow(j, new Date(done.getTime() + 48 * H)).visible).toBe(false);
      expect(siteWindow(j, done).closesAt).toBe(new Date(done.getTime() + 48 * H).toISOString());
    }
  });
  it("CANCELLED closes 48h after cancelledAt", () => {
    const c = at(-30 * H);
    const j = { status: "CANCELLED", scheduledStart: start, completedAt: null, cancelledAt: c } as const;
    expect(siteWindow(j, new Date(c.getTime() + 48 * H - 1)).visible).toBe(true);
    expect(siteWindow(j, new Date(c.getTime() + 48 * H)).visible).toBe(false);
  });
  it("a closed job without its closing time fails closed", () => {
    for (const status of ["DONE", "PAID", "CANCELLED"] as const) {
      expect(siteWindow({ status, scheduledStart: start, completedAt: null, cancelledAt: null }, at(0)).visible).toBe(false);
    }
  });
});

describe("SEC-32 crew mapping", () => {
  const row = {
    id: "00000000-0000-4000-8000-000000000001", reference: "JOB-000001", status: "SCHEDULED", scheduledStart: start, scheduledEnd: at(2 * H), startedAt: null, completedAt: null, cancelledAt: null,
    onSiteMinutes: null, notes: null, cancelReason: null, service: { name: "Deep clean" }, addressId: "a1", checklist: [], photos: [], statusEvents: [],
  } as unknown as CrewJobRow;
  const addr: CrewAddressRow = { id: "a1", line1: "1 Mabini St", line2: null, postcode: "6000", contactName: "Rosa", accessNotes: "", latitude: null, longitude: null };

  it("shows the address inside the window and keeps a blank accessNotes a real value", () => {
    const v = toCrewJob(row, new Map([["a1", addr]]), at(-1 * H));
    expect(v.address).toEqual({ line1: "1 Mabini St", line2: null, postcode: "6000", contactName: "Rosa", accessNotes: "", latitude: null, longitude: null });
    expect(v.site).toEqual({ visible: true, opensAt: at(-24 * H).toISOString(), closesAt: null });
  });
  it("a missing row (hidden by RLS) is address null, site.visible false, no throw", () => {
    const v = toCrewJob(row, new Map(), at(-1 * H));
    expect(v.address).toBeNull();
    expect(v.site.visible).toBe(false);
  });
  it("outside the computed window the address is withheld even if the database returned it", () => {
    const v = toCrewJob(row, new Map([["a1", addr]]), at(-48 * H));
    expect(v.address).toBeNull();
    expect(v.site).toMatchObject({ visible: false, opensAt: at(-24 * H).toISOString() });
    expect(JSON.stringify(v)).not.toContain("Mabini");
  });
});
