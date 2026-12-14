import { describe, expect, it } from "vitest";
import { busyWindow, detectConflicts, endFromDuration, overlaps, postcodeInServiceArea, slotProblem, withinWorkingHours } from "../../src/scheduling/slots.js";

const t = (iso: string) => new Date(`${iso}Z`);
const slot = (a: string, b: string) => ({ start: t(a), end: t(b) });
const TZ = "Asia/Manila"; // UTC+8
// 09:00-17:00 local on weekdays = 01:00-09:00 UTC
const hours = { mon: [["09:00", "17:00"]], tue: [["09:00", "17:00"]], wed: [["09:00", "17:00"]], thu: [["09:00", "17:00"]], fri: [["09:00", "17:00"]] } as never;

describe("busyWindow and overlaps (travel buffer)", () => {
  it("adds the city's travel buffer after the job", () => {
    const w = busyWindow(slot("2026-12-14T01:00:00", "2026-12-14T03:00:00"), 30);
    expect(w.end.toISOString()).toBe("2026-12-14T03:30:00.000Z");
  });
  it("a job may start exactly when the previous one's buffer ends, not a minute before", () => {
    const first = busyWindow(slot("2026-12-14T01:00:00", "2026-12-14T03:00:00"), 30);
    expect(overlaps(first, slot("2026-12-14T03:30:00", "2026-12-14T05:00:00"))).toBe(false);
    expect(overlaps(first, slot("2026-12-14T03:29:00", "2026-12-14T05:00:00"))).toBe(true);
  });
  it("touching ranges do not overlap; containment does", () => {
    expect(overlaps(slot("2026-12-14T01:00:00", "2026-12-14T02:00:00"), slot("2026-12-14T02:00:00", "2026-12-14T03:00:00"))).toBe(false);
    expect(overlaps(slot("2026-12-14T01:00:00", "2026-12-14T05:00:00"), slot("2026-12-14T02:00:00", "2026-12-14T03:00:00"))).toBe(true);
  });
  it("a zero or negative buffer adds nothing", () => {
    expect(busyWindow(slot("2026-12-14T01:00:00", "2026-12-14T03:00:00"), -5).end.toISOString()).toBe("2026-12-14T03:00:00.000Z");
  });
});

describe("slotProblem and endFromDuration", () => {
  it("rejects end before or equal to start and anything over 12 hours", () => {
    expect(slotProblem(t("2026-12-14T03:00:00"), t("2026-12-14T03:00:00"))).toBe("end_not_after_start");
    expect(slotProblem(t("2026-12-14T03:00:00"), t("2026-12-14T02:00:00"))).toBe("end_not_after_start");
    expect(slotProblem(t("2026-12-14T00:00:00"), t("2026-12-14T12:01:00"))).toBe("too_long");
    expect(slotProblem(t("2026-12-14T00:00:00"), t("2026-12-14T12:00:00"))).toBeNull();
  });
  it("adds the service duration", () => {
    expect(endFromDuration(t("2026-12-14T01:00:00"), 150).toISOString()).toBe("2026-12-14T03:30:00.000Z");
  });
});

describe("withinWorkingHours (city time zone)", () => {
  it("inside the shift, on one local day", () => {
    expect(withinWorkingHours(hours, TZ, slot("2026-12-14T01:00:00", "2026-12-14T03:00:00"))).toBe(true); // Mon 09:00-11:00
  });
  it("the end may touch the end of the shift", () => {
    expect(withinWorkingHours(hours, TZ, slot("2026-12-14T07:00:00", "2026-12-14T09:00:00"))).toBe(true); // 15:00-17:00
  });
  it("outside: starts before, ends after, a day off, or crosses midnight", () => {
    expect(withinWorkingHours(hours, TZ, slot("2026-12-14T00:00:00", "2026-12-14T02:00:00"))).toBe(false); // 08:00-10:00
    expect(withinWorkingHours(hours, TZ, slot("2026-12-14T08:00:00", "2026-12-14T10:00:00"))).toBe(false); // 16:00-18:00
    expect(withinWorkingHours(hours, TZ, slot("2026-12-13T01:00:00", "2026-12-13T03:00:00"))).toBe(false); // Sunday
    expect(withinWorkingHours(hours, TZ, slot("2026-12-14T15:00:00", "2026-12-14T17:00:00"))).toBe(false); // 23:00-01:00
  });
  it("no schedule set means no limit; a one-off availability window can cover an off hour", () => {
    expect(withinWorkingHours(null, TZ, slot("2026-12-13T01:00:00", "2026-12-13T03:00:00"))).toBe(true);
    const sunday = slot("2026-12-13T01:00:00", "2026-12-13T03:00:00");
    expect(withinWorkingHours(hours, TZ, sunday, [slot("2026-12-13T00:00:00", "2026-12-13T04:00:00")])).toBe(true);
  });
  it("uses the CITY zone, not UTC: 09:00 UTC is 17:00 in Manila (still inside), 09:30 UTC is not", () => {
    expect(withinWorkingHours(hours, TZ, slot("2026-12-14T08:00:00", "2026-12-14T09:00:00"))).toBe(true);
    expect(withinWorkingHours(hours, TZ, slot("2026-12-14T08:30:00", "2026-12-14T09:30:00"))).toBe(false);
  });
});

describe("postcodeInServiceArea (same rule as app_in_service_area)", () => {
  const row = (code: string, serviceId: string | null = null, active = true) => ({ code, serviceId, active });
  it("no rows = unrestricted", () => expect(postcodeInServiceArea([], "s1", "9999")).toBe(true));
  it("a code is a case-insensitive prefix, spaces trimmed", () => {
    expect(postcodeInServiceArea([row("6000")], "s1", " 6000 ")).toBe(true);
    expect(postcodeInServiceArea([row("6000")], "s1", "6001")).toBe(false);
    expect(postcodeInServiceArea([row("ab1")], "s1", "AB12 3CD")).toBe(true);
  });
  it("rows for exactly this service win over the all-service rows", () => {
    const rows = [row("6000"), row("7000", "s1")];
    expect(postcodeInServiceArea(rows, "s1", "7000")).toBe(true);
    expect(postcodeInServiceArea(rows, "s1", "6000")).toBe(false);
    expect(postcodeInServiceArea(rows, "s2", "6000")).toBe(true); // another service falls back to the all-service rows
  });
  it("inactive rows do not count; if none remain the city is unrestricted", () => {
    expect(postcodeInServiceArea([row("6000", null, false)], "s1", "1234")).toBe(true);
  });
});

describe("detectConflicts (mirror of app_schedule_check)", () => {
  const base = { job: slot("2026-12-14T01:00:00", "2026-12-14T03:00:00"), bufferMin: 30, timeZone: TZ, workingHours: hours, assignments: [], timeOff: [] };
  it("a free person has none", () => expect(detectConflicts(base)).toEqual([]));
  it("lists double booking, then time off, then off shift", () => {
    const out = detectConflicts({
      ...base,
      job: slot("2026-12-14T08:00:00", "2026-12-14T10:00:00"), // 16:00-18:00 local: past the shift
      assignments: [{ jobId: "j1", slot: slot("2026-12-14T07:00:00", "2026-12-14T08:30:00") }],
      timeOff: [{ id: "t1", slot: slot("2026-12-14T09:00:00", "2026-12-14T12:00:00") }],
    });
    expect(out.map((c) => c.kind)).toEqual(["DOUBLE_BOOKED", "TIME_OFF", "OUTSIDE_HOURS"]);
    expect(out[0]?.refId).toBe("j1");
  });
  it("the buffer counts for the NEW job too: a job ending right before an existing one needs the gap", () => {
    const next = { jobId: "j2", slot: busyWindow(slot("2026-12-14T03:15:00", "2026-12-14T05:00:00"), 30) };
    expect(detectConflicts({ ...base, assignments: [next] }).map((c) => c.kind)).toEqual(["DOUBLE_BOOKED"]); // 03:00 + 30 min reaches 03:30 > 03:15
    expect(detectConflicts({ ...base, assignments: [{ jobId: "j2", slot: busyWindow(slot("2026-12-14T03:30:00", "2026-12-14T05:00:00"), 30) }] })).toEqual([]);
  });
  it("the job being moved does not clash with itself", () => {
    const self = { jobId: "me", slot: busyWindow(base.job, 30) };
    expect(detectConflicts({ ...base, assignments: [self], excludeJobId: "me" })).toEqual([]);
    expect(detectConflicts({ ...base, assignments: [self] })).toHaveLength(1);
  });
});
