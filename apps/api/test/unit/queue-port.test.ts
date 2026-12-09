import { describe, expect, it } from "vitest";
import { RouteLeadData, routeJobId, SlaCheckData, SlaSweepData, slaDelayMs, slaJobId, sweepSchedulerId } from "../../src/queue/queue.port.js";

const id = "0e000000-0000-4000-8000-000000000001";

describe("job ids", () => {
  it("are deterministic, never contain ':' and are not all digits (BullMQ rules)", () => {
    const ids = [routeJobId(id), slaJobId(id, 1_800_000_000_000), sweepSchedulerId(id)];
    for (const j of ids) {
      expect(j).not.toContain(":");
      expect(/^\d+$/.test(j)).toBe(false);
    }
    expect(slaJobId(id, 5)).toBe(slaJobId(id, 5));
    expect(slaJobId(id, 5)).not.toBe(slaJobId(id, 6));
  });
});

describe("slaDelayMs", () => {
  it("is the time until the deadline, never negative", () => {
    const now = new Date("2026-12-07T09:00:00Z");
    expect(slaDelayMs(new Date("2026-12-07T09:15:00Z"), now)).toBe(900_000);
    expect(slaDelayMs(new Date("2026-12-07T08:00:00Z"), now)).toBe(0);
  });
});

describe("job payloads carry ids and numbers only", () => {
  it("accepts the documented shapes and drops anything else (no names or phones in Redis)", () => {
    expect(RouteLeadData.parse({ companyId: id, leadId: id, phone: "0917", name: "Rhea" })).toEqual({ companyId: id, leadId: id });
    expect(SlaCheckData.parse({ companyId: id, leadId: id, dueAtMs: 5 })).toEqual({ companyId: id, leadId: id, dueAtMs: 5 });
    expect(SlaSweepData.parse({ companyId: id })).toEqual({ companyId: id });
  });
  it("refuses malformed payloads", () => {
    expect(RouteLeadData.safeParse({ companyId: "x", leadId: id }).success).toBe(false);
    expect(SlaCheckData.safeParse({ companyId: id, leadId: id, dueAtMs: -1 }).success).toBe(false);
    expect(SlaSweepData.safeParse({}).success).toBe(false);
  });
});
