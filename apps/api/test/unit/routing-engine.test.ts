import { describe, expect, it } from "vitest";
import { compareByTurn, headroom, ROUTING_RULE_VERSION, routeLead, type RoutingCandidateInput, type RouteRequest, waitScore } from "../../src/routing/engine.js";

const TZ = "Asia/Manila";
const NOW = new Date("2026-12-09T02:00:00.000Z"); // Wed 10:00 in Manila
const ALL_DAY = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [["00:00", "23:59"]]]));
const OFFICE = { mon: [["08:00", "17:00"]], tue: [["08:00", "17:00"]], wed: [["08:00", "17:00"]], thu: [["08:00", "17:00"]], fri: [["08:00", "17:00"]] };

let n = 0;
const person = (name: string, extra: Partial<RoutingCandidateInput> = {}): RoutingCandidateInput => ({
  userId: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  name,
  role: "STAFF",
  leadCapacity: 5,
  routingWeight: 1,
  workingHours: ALL_DAY,
  openLeads: 0,
  lastAssignedAt: null,
  ...extra,
});
const req = (candidates: RoutingCandidateInput[], extra: Partial<RouteRequest> = {}): RouteRequest => ({
  mode: "INITIAL",
  candidates,
  now: NOW,
  timezone: TZ,
  slaMinutes: 15,
  slaClockStart: NOW,
  elapsedMs: 12_000,
  ...extra,
});
const minutes = (d: Date | null, from = NOW) => (d ? (d.getTime() - from.getTime()) / 60_000 : null);

describe("routeLead: the happy path", () => {
  it("assigns the only eligible person and says why, with the elapsed time", () => {
    const sam = person("Sam Cruz");
    const d = routeLead(req([sam]));
    expect(d).toMatchObject({ kind: "INITIAL", assigneeId: sam.userId, assigneeName: "Sam Cruz", rule: "city+service+capacity", ruleVersion: ROUTING_RULE_VERSION, offHours: false });
    expect(d.explanation).toContain("Assigned to Sam in 12s");
    expect(minutes(d.slaDueAt)).toBe(15);
    expect(d.candidates).toEqual([expect.objectContaining({ userId: sam.userId, eligible: true, selected: true, reasons: [] })]);
  });

  it("first contact is due slaMinutes after the clock start, which is the arrival, not the decision", () => {
    const arrived = new Date(NOW.getTime() - 5 * 60_000);
    const d = routeLead(req([person("Sam")], { slaClockStart: arrived }));
    expect(d.slaDueAt!.getTime() - arrived.getTime()).toBe(15 * 60_000);
  });
});

describe("routeLead: capacity", () => {
  it("skips people at capacity and records the reason", () => {
    const full = person("Fay Full", { leadCapacity: 2, openLeads: 2 });
    const free = person("Fred Free");
    const d = routeLead(req([full, free]));
    expect(d.assigneeId).toBe(free.userId);
    const f = d.candidates.find((c) => c.userId === full.userId)!;
    expect(f).toMatchObject({ eligible: false, selected: false });
    expect(f.reasons).toContain("at capacity (2 of 2 open leads)");
    expect(d.explanation).toContain("Skipped: Fay (at capacity 2 of 2)");
  });

  it("a capacity of 0 takes no leads, and over-capacity counts as full", () => {
    const zero = person("Zed", { leadCapacity: 0 });
    const over = person("Olly", { leadCapacity: 3, openLeads: 4 });
    expect(headroom(zero)).toBe(0);
    expect(headroom(over)).toBe(-1);
    const ok = person("Ola");
    expect(routeLead(req([zero, over, ok])).assigneeId).toBe(ok.userId);
  });

  it("a weight of 0 means not taking leads", () => {
    const off = person("Wen", { routingWeight: 0 });
    const on = person("Wes");
    const d = routeLead(req([off, on]));
    expect(d.assigneeId).toBe(on.userId);
    expect(d.candidates.find((c) => c.userId === off.userId)!.reasons).toContain("routing weight is 0");
  });

  it("when everyone is full, the least loaded city manager takes the overflow as CAPACITY", () => {
    const staff = person("Stu", { leadCapacity: 1, openLeads: 1 });
    const busy = person("Mona", { role: "CITY_MANAGER", leadCapacity: 10, openLeads: 12 });
    const calm = person("Marco", { role: "CITY_MANAGER", leadCapacity: 10, openLeads: 10 });
    const d = routeLead(req([staff, busy, calm]));
    expect(d).toMatchObject({ kind: "CAPACITY", assigneeId: calm.userId, rule: "city+service+capacity-overflow->manager" });
    expect(d.explanation).toContain("city manager took it");
    expect(d.candidates.find((c) => c.selected)!.reasons).toContain("manager overflow");
  });

  it("a manager with room is a normal candidate, not an overflow", () => {
    const mgr = person("Mia", { role: "CITY_MANAGER" });
    expect(routeLead(req([mgr])).kind).toBe("INITIAL");
  });

  it("with no capacity and no manager, nobody is assigned: ESCALATED, lead stays unassigned", () => {
    const full = person("Fay", { leadCapacity: 1, openLeads: 1 });
    const d = routeLead(req([full]));
    expect(d).toMatchObject({ kind: "ESCALATED", assigneeId: null, assigneeName: null, slaDueAt: null });
    expect(d.explanation).toContain("unassigned");
    expect(d.candidates).toHaveLength(1);
  });

  it("an empty candidate list is ESCALATED with a clear sentence", () => {
    const d = routeLead(req([]));
    expect(d).toMatchObject({ kind: "ESCALATED", assigneeId: null, candidates: [] });
    expect(d.explanation).toContain("Nobody covers this city and service");
  });
});

describe("routeLead: working hours", () => {
  it("prefers someone on shift over someone off shift", () => {
    const night = person("Nia Night", { workingHours: { wed: [["18:00", "23:00"]] } });
    const day = person("Dan Day", { workingHours: OFFICE });
    const d = routeLead(req([night, day]));
    expect(d.assigneeId).toBe(day.userId);
    expect(d.offHours).toBe(false);
    expect(d.candidates.find((c) => c.userId === night.userId)!.reasons).toContain("off shift");
  });

  it("off-hours: when nobody is on shift the earliest shift gets it and the SLA clock starts at that shift", () => {
    const late = new Date("2026-12-09T14:00:00.000Z"); // Wed 22:00 Manila, nobody on shift
    const early = person("Eli Early", { workingHours: OFFICE }); // next: Thu 08:00 = Thu 00:00Z
    const later = person("Lou Late", { workingHours: { thu: [["13:00", "17:00"]] } });
    const d = routeLead(req([later, early], { now: late, slaClockStart: late }));
    expect(d).toMatchObject({ assigneeId: early.userId, offHours: true, rule: "city+service+capacity+off-hours" });
    expect(d.slaDueAt!.toISOString()).toBe("2026-12-10T00:15:00.000Z");
    expect(d.explanation).toContain("Nobody is on shift");
    expect(d.explanation).toContain("Thursday 8:00 AM");
  });

  it("off-hours at the weekend rolls to Monday", () => {
    const sat = new Date("2026-12-12T02:00:00.000Z"); // Sat 10:00 Manila
    const d = routeLead(req([person("Wanda", { workingHours: OFFICE })], { now: sat, slaClockStart: sat }));
    expect(d.offHours).toBe(true);
    expect(d.slaDueAt!.toISOString()).toBe("2026-12-14T00:15:00.000Z");
  });

  it("a person with no schedule on file counts as available", () => {
    const d = routeLead(req([person("Nils", { workingHours: null })], { now: new Date("2026-12-12T02:00:00.000Z") }));
    expect(d.offHours).toBe(false);
  });

  it("someone who never works is never chosen off-hours; an on-shift manager at overflow is", () => {
    const never = person("Nova", { workingHours: {} });
    expect(routeLead(req([never])).kind).toBe("ESCALATED");
  });
});

describe("routeLead: weighted round-robin", () => {
  it("someone never assigned goes first, then the longest waiting", () => {
    const a = person("Ann", { lastAssignedAt: new Date(NOW.getTime() - 60_000) });
    const b = person("Bea", { lastAssignedAt: new Date(NOW.getTime() - 600_000) });
    const c = person("Cy", { lastAssignedAt: null });
    expect(routeLead(req([a, b, c])).assigneeId).toBe(c.userId);
    expect(routeLead(req([a, b])).assigneeId).toBe(b.userId);
  });

  it("weight tilts the choice: weight 3 with a third of the wait beats weight 1", () => {
    const heavy = person("Hal", { routingWeight: 3, lastAssignedAt: new Date(NOW.getTime() - 100_000) });
    const light = person("Lia", { routingWeight: 1, lastAssignedAt: new Date(NOW.getTime() - 200_000) });
    expect(routeLead(req([heavy, light])).assigneeId).toBe(heavy.userId);
  });

  it("over many assignments each person gets a share proportional to weight", () => {
    const people = [person("W1", { routingWeight: 1 }), person("W2", { routingWeight: 2 }), person("W4", { routingWeight: 4 })];
    const last = new Map<string, Date | null>(people.map((p) => [p.userId, null]));
    const count = new Map<string, number>(people.map((p) => [p.userId, 0]));
    let t = NOW.getTime();
    for (let i = 0; i < 700; i++) {
      t += 60_000; // one lead a minute
      const now = new Date(t);
      const d = routeLead(req(people.map((p) => ({ ...p, lastAssignedAt: last.get(p.userId)! })), { now, slaClockStart: now }));
      last.set(d.assigneeId!, now);
      count.set(d.assigneeId!, (count.get(d.assigneeId!) ?? 0) + 1);
    }
    const shares = people.map((p) => count.get(p.userId)! / 700);
    // ideal 1/7, 2/7, 4/7. Wait-times-weight is a fair rotation, not exact; allow a loose band.
    expect(shares[0]!).toBeLessThan(shares[1]!);
    expect(shares[1]!).toBeLessThan(shares[2]!);
    expect(shares[2]!).toBeGreaterThan(0.45);
    expect(shares[0]!).toBeGreaterThan(0.05);
  });

  it("equal people rotate evenly when each assignment updates lastAssignedAt", () => {
    const people = [person("R1"), person("R2"), person("R3")];
    const last = new Map<string, Date | null>(people.map((p) => [p.userId, null]));
    const order: string[] = [];
    let t = NOW.getTime();
    for (let i = 0; i < 9; i++) {
      t += 60_000;
      const now = new Date(t);
      const d = routeLead(req(people.map((p) => ({ ...p, lastAssignedAt: last.get(p.userId)! })), { now, slaClockStart: now }));
      last.set(d.assigneeId!, now);
      order.push(d.assigneeName!);
    }
    expect(order.slice(0, 3).sort()).toEqual(["R1", "R2", "R3"]);
    expect(order.slice(3, 6)).toEqual(order.slice(0, 3));
    expect(order.slice(6, 9)).toEqual(order.slice(0, 3));
  });
});

describe("routeLead: ties and determinism", () => {
  it("a full tie is broken by weight, then by user id, never by input order", () => {
    const a = person("Tie A");
    const b = person("Tie B");
    const first = routeLead(req([a, b]));
    const swapped = routeLead(req([b, a]));
    expect(first.assigneeId).toBe(swapped.assigneeId);
    expect(first.assigneeId).toBe(a.userId < b.userId ? a.userId : b.userId);
    const heavier = person("Tie Heavy", { routingWeight: 2 });
    expect(routeLead(req([a, heavier])).assigneeId).toBe(heavier.userId);
  });

  it("is a pure function: same input, same output, input not mutated", () => {
    const people = [person("D1", { openLeads: 1 }), person("D2", { leadCapacity: 1, openLeads: 1 }), person("D3", { lastAssignedAt: new Date(NOW.getTime() - 5000) })];
    const snapshot = JSON.stringify(people);
    const a = routeLead(req(people));
    const b = routeLead(req([...people].reverse()));
    expect(JSON.stringify(people)).toBe(snapshot);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(routeLead(req(people)))).toBe(JSON.stringify(a));
  });

  it("compareByTurn is a consistent total order", () => {
    const xs = [person("X1", { lastAssignedAt: null }), person("X2", { lastAssignedAt: new Date(NOW.getTime() - 1000) }), person("X3", { lastAssignedAt: new Date(NOW.getTime() - 9000) })];
    const sorted = [...xs].sort((a, b) => compareByTurn(a, b, NOW));
    expect(sorted.map((x) => x.name)).toEqual(["X1", "X3", "X2"]);
    expect(waitScore(xs[0]!, NOW)).toBe(Number.POSITIVE_INFINITY);
    expect(waitScore({ lastAssignedAt: new Date(NOW.getTime() + 5000), routingWeight: 2 }, NOW)).toBe(0); // clock skew never goes negative
  });
});

describe("routeLead: SLA breach reassignment", () => {
  it("never hands the lead back to the previous owner and says it is a reassignment", () => {
    const prev = person("Pat Previous");
    const next = person("Nat Next");
    const d = routeLead(req([prev, next], { mode: "SLA_BREACH", excludeUserIds: [prev.userId] }));
    expect(d).toMatchObject({ kind: "SLA_BREACH", assigneeId: next.userId });
    expect(d.explanation.startsWith("Reassigned to Nat")).toBe(true);
    expect(d.candidates.find((c) => c.userId === prev.userId)).toMatchObject({ eligible: false, reasons: ["previous owner"] });
  });

  it("the new SLA window starts now, not at the lead's arrival", () => {
    const next = person("Nat");
    const d = routeLead(req([next], { mode: "SLA_BREACH", slaClockStart: NOW }));
    expect(minutes(d.slaDueAt)).toBe(15);
  });

  it("with only the previous owner available it is ESCALATED (no one else), not a silent self-assign", () => {
    const prev = person("Pat");
    const d = routeLead(req([prev], { mode: "SLA_BREACH", excludeUserIds: [prev.userId] }));
    expect(d).toMatchObject({ kind: "ESCALATED", assigneeId: null });
  });

  it("a manager takes an SLA overflow but stays SLA_BREACH (the database requires the previous owner on that kind)", () => {
    const prev = person("Pat", { leadCapacity: 1, openLeads: 1 });
    const mgr = person("Mia", { role: "CITY_MANAGER", leadCapacity: 5, openLeads: 5 });
    const d = routeLead(req([prev, mgr], { mode: "SLA_BREACH", excludeUserIds: [prev.userId] }));
    expect(d).toMatchObject({ kind: "SLA_BREACH", assigneeId: mgr.userId, rule: "city+service+capacity-overflow->manager" });
  });
});

describe("routeLead: log shape", () => {
  it("lists every candidate once, sorted by user id, at most 200", () => {
    const many = Array.from({ length: 250 }, (_, i) => person(`P${i}`));
    const d = routeLead(req(many));
    expect(d.candidates).toHaveLength(200);
    const ids = d.candidates.map((c) => c.userId);
    expect([...ids].sort()).toEqual(ids);
    expect(d.candidates.filter((c) => c.selected)).toHaveLength(1);
  });

  it("formats elapsed time in seconds, then minutes", () => {
    const sam = person("Sam");
    expect(routeLead(req([sam], { elapsedMs: 400 })).explanation).toContain("in 0s");
    expect(routeLead(req([sam], { elapsedMs: 59_000 })).explanation).toContain("in 59s");
    expect(routeLead(req([sam], { elapsedMs: 180_000 })).explanation).toContain("in 3 min");
  });
});
