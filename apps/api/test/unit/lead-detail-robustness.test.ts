import { describe, expect, it } from "vitest";
import { normalizeCandidates, toLeadDetail, type DetailExtras, type LeadListRow } from "../../src/leads/lead-mapper.js";
import { staffMaySeeEvent } from "../../src/leads/staff-events.js";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const ID = "33333333-3333-4333-8333-333333333333";
const at = new Date("2026-12-01T00:00:00Z");

const leadRow = {
  id: ID, name: "Ana", phone: "+639171234567", email: null, cityId: U1, serviceId: U2, customerId: null, status: "ASSIGNED", assigneeId: U1,
  channel: "DIRECT", utmCampaign: null, utmSource: null, utmMedium: null, utmTerm: null, utmContent: null, gclid: null, fbclid: null, landingPage: null, referrer: null,
  createdAt: at, slaDueAt: null, firstContactAt: null, slaBreachedAt: null, matchUnverified: false,
  assignee: { name: "Ronnie" }, service: { name: "Regular clean" }, city: { name: "Cebu" }, routing: [],
} as unknown as LeadListRow;

const decision = (candidates: unknown, over: Partial<DetailExtras["routing"][number]> = {}): DetailExtras["routing"][number] => ({
  id: ID, kind: "INITIAL", createdAt: at, ruleVersion: 1, rule: "r", explanation: "x", assigneeId: U1, assignee: { name: "Ronnie" },
  previousAssigneeId: null, previousAssignee: null, actor: null, reason: null, decidedInMs: 10, candidates, ...over,
});
const extras = (routing: DetailExtras["routing"], events: DetailExtras["events"] = []): DetailExtras => ({ message: null, events, routing });

describe("normalizeCandidates (legacy rows)", () => {
  it("defaults openLeads, capacity and weight on a row written before they existed", () => {
    const legacy = [{ userId: U1, name: "Ronnie", eligible: true, selected: true, reasons: ["city match"] }];
    expect(normalizeCandidates(legacy).candidates).toEqual([{ ...legacy[0], openLeads: 0, capacity: 0, weight: 0 }]);
  });
  it("keeps current values untouched", () => {
    const c = { userId: U1, name: "R", eligible: true, selected: false, reasons: [], openLeads: 3, capacity: 6, weight: 2 };
    expect(normalizeCandidates([c]).candidates).toEqual([c]);
  });
  it("drops unusable entries and non-arrays instead of throwing", () => {
    expect(normalizeCandidates([null, 5, { userId: "nope" }]).dropped).toBe(3);
    expect(normalizeCandidates("garbage").candidates).toEqual([]);
    expect(normalizeCandidates(null)).toEqual({ candidates: [], dropped: 0 });
  });
  it("trims over-long reasons to the contract", () => {
    const r = normalizeCandidates([{ userId: U1, name: "R", eligible: true, selected: true, reasons: Array(20).fill("x".repeat(300)) }]).candidates[0]!;
    expect(r.reasons).toHaveLength(10);
    expect(r.reasons[0]).toHaveLength(200);
  });
});

describe("toLeadDetail on stored data of an older shape", () => {
  it("does not throw for legacy candidates", () => {
    const d = toLeadDetail(leadRow, extras([decision([{ userId: U1, name: "R", eligible: true, selected: true, reasons: [] }])]), at);
    expect(d.routing[0]!.candidates[0]!.openLeads).toBe(0);
  });
  it("omits one malformed decision and still returns the rest", () => {
    const d = toLeadDetail(leadRow, extras([decision([], { id: "not-a-uuid" }), decision([])]), at);
    expect(d.routing).toHaveLength(1);
  });
  it("omits a malformed event and still returns the lead", () => {
    const ev = [{ id: "bad", kind: "ASSIGNED" as const, at, text: "t", actor: null }, { id: ID, kind: "NOTE" as const, at, text: "ok", actor: null }];
    expect(toLeadDetail(leadRow, extras([], ev), at).events).toHaveLength(1);
  });
});

describe("staffMaySeeEvent (SEC-17)", () => {
  const own = new Set(["Assigned to Bea in 1s"]);
  const e = (text: string, actorId: string | null, kind = "ASSIGNED") => ({ kind, text, actorId });
  it("hides the first owner's routing text from the next owner", () => {
    expect(staffMaySeeEvent(e("Assigned to Ronnie in 0s. Skipped: Bea (at capacity)", null), U2, own)).toBe(false);
  });
  it("shows the automatic line that gave the viewer the lead", () => {
    expect(staffMaySeeEvent(e("Assigned to Bea in 1s", null), U2, own)).toBe(true);
  });
  it("hides a manager's line, shows the viewer's own", () => {
    expect(staffMaySeeEvent(e("Moved from A to B. Reason: x", U1), U2, own)).toBe(false);
    expect(staffMaySeeEvent(e("mine", U2), U2, own)).toBe(true);
  });
  it("leaves other event kinds alone", () => {
    expect(staffMaySeeEvent(e("First contact made.", U1, "REPLIED"), U2, own)).toBe(true);
  });
});
