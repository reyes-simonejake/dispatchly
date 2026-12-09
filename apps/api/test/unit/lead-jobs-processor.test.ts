import { describe, expect, it, vi } from "vitest";
import { LeadJobProcessor } from "../../src/routing/lead-jobs.processor.js";
import type { RouteOutcome, RoutingService } from "../../src/routing/routing.service.js";

const co = "0e000000-0000-4000-8000-000000000001";
const lead = "0e000000-0000-4000-8000-000000000002";
const now = new Date("2026-12-07T09:00:00Z");
const future = new Date("2026-12-07T09:15:00Z");

function setup(opts: { route?: RouteOutcome | RouteOutcome[]; sla?: RouteOutcome | RouteOutcome[]; due?: string[]; failQueue?: boolean }) {
  const seq = (v: RouteOutcome | RouteOutcome[] | undefined, fallback: RouteOutcome) => {
    const list = Array.isArray(v) ? [...v] : [v ?? fallback];
    return vi.fn(async () => (list.length > 1 ? list.shift()! : list[0]!));
  };
  const routing = {
    routeNewLead: seq(opts.route, { result: "skipped", leadId: lead, reason: "not_found", slaDueAt: null }),
    slaReassign: seq(opts.sla, { result: "skipped", leadId: lead, reason: "not_found", slaDueAt: null }),
    findDue: vi.fn(async () => opts.due ?? []),
  };
  const queue = {
    enqueueRoute: vi.fn(async () => undefined),
    scheduleSlaCheck: vi.fn(async () => {
      if (opts.failQueue) throw new Error("redis down");
    }),
    ensureSweeper: vi.fn(async () => undefined),
  };
  return { routing, queue, processor: new LeadJobProcessor(routing as unknown as RoutingService, queue) };
}

describe("LeadJobProcessor: route-lead", () => {
  it("schedules the SLA check and the sweeper after assigning", async () => {
    const t = setup({ route: { result: "assigned", leadId: lead, assigneeId: "u", slaDueAt: future, kind: "INITIAL" } });
    await t.processor.handle("route-lead", { companyId: co, leadId: lead }, now);
    expect(t.queue.scheduleSlaCheck).toHaveBeenCalledWith({ companyId: co, leadId: lead, dueAt: future });
    expect(t.queue.ensureSweeper).toHaveBeenCalledWith(co);
  });

  it("a retry of an already routed lead re-schedules the same deadline (repairs a lost SLA job)", async () => {
    const t = setup({ route: { result: "skipped", leadId: lead, reason: "already_routed", slaDueAt: future } });
    await t.processor.handle("route-lead", { companyId: co, leadId: lead }, now);
    expect(t.queue.scheduleSlaCheck).toHaveBeenCalledWith({ companyId: co, leadId: lead, dueAt: future });
  });

  it("schedules nothing for a missing lead or one that was contacted", async () => {
    const a = setup({});
    await a.processor.handle("route-lead", { companyId: co, leadId: lead }, now);
    const b = setup({ route: { result: "skipped", leadId: lead, reason: "already_routed", slaDueAt: null } });
    await b.processor.handle("route-lead", { companyId: co, leadId: lead }, now);
    expect(a.queue.scheduleSlaCheck).not.toHaveBeenCalled();
    expect(b.queue.scheduleSlaCheck).not.toHaveBeenCalled();
  });

  it("fails (so BullMQ retries) when the follow-up cannot be queued, but a failing sweeper registration is only a warning", async () => {
    const t = setup({ route: { result: "assigned", leadId: lead, assigneeId: "u", slaDueAt: future, kind: "INITIAL" }, failQueue: true });
    await expect(t.processor.handle("route-lead", { companyId: co, leadId: lead }, now)).rejects.toThrow("redis down");
    const u = setup({ route: { result: "assigned", leadId: lead, assigneeId: "u", slaDueAt: future, kind: "INITIAL" } });
    u.queue.ensureSweeper.mockRejectedValueOnce(new Error("nope"));
    await expect(u.processor.handle("route-lead", { companyId: co, leadId: lead }, now)).resolves.toBeTruthy();
  });
});

describe("LeadJobProcessor: sla-check", () => {
  it("schedules the next check after a reassignment", async () => {
    const t = setup({ sla: { result: "assigned", leadId: lead, assigneeId: "u", slaDueAt: future, kind: "SLA_BREACH" } });
    await t.processor.handle("sla-check", { companyId: co, leadId: lead, dueAtMs: now.getTime() }, now);
    expect(t.queue.scheduleSlaCheck).toHaveBeenCalledWith({ companyId: co, leadId: lead, dueAt: future });
  });

  it("an early job re-schedules the real deadline; an escalation whose deadline is past retries in a minute", async () => {
    const early = setup({ sla: { result: "skipped", leadId: lead, reason: "not_due", slaDueAt: future } });
    await early.processor.handle("sla-check", { companyId: co, leadId: lead, dueAtMs: 1 }, now);
    expect(early.queue.scheduleSlaCheck).toHaveBeenCalledWith({ companyId: co, leadId: lead, dueAt: future });
    const past = setup({ sla: { result: "escalated", leadId: lead, slaDueAt: new Date(now.getTime() - 1000) } });
    await past.processor.handle("sla-check", { companyId: co, leadId: lead, dueAtMs: 1 }, now);
    expect(past.queue.scheduleSlaCheck).toHaveBeenCalledWith({ companyId: co, leadId: lead, dueAt: new Date(now.getTime() + 60_000) });
  });

  it("does nothing further for a contacted or closed lead", async () => {
    const t = setup({ sla: { result: "skipped", leadId: lead, reason: "contacted", slaDueAt: null } });
    await t.processor.handle("sla-check", { companyId: co, leadId: lead, dueAtMs: 1 }, now);
    expect(t.queue.scheduleSlaCheck).not.toHaveBeenCalled();
  });
});

describe("LeadJobProcessor: sla-sweep", () => {
  it("routes unrouted leads and reassigns overdue ones, counting outcomes", async () => {
    const t = setup({
      due: ["a", "b", "c"],
      route: [
        { result: "assigned", leadId: "a", assigneeId: "u", slaDueAt: future, kind: "INITIAL" },
        { result: "skipped", leadId: "b", reason: "already_routed", slaDueAt: now },
        { result: "escalated", leadId: "c", slaDueAt: null },
      ],
      sla: { result: "assigned", leadId: "b", assigneeId: "v", slaDueAt: future, kind: "SLA_BREACH" },
    });
    const res = await t.processor.handle("sla-sweep", { companyId: co }, now);
    expect(res).toEqual({ checked: 3, assigned: 2, escalated: 1, failed: 0 });
    expect(t.routing.slaReassign).toHaveBeenCalledTimes(1);
  });

  it("one bad lead does not stop the sweep", async () => {
    const t = setup({ due: ["a", "b"] });
    t.routing.routeNewLead.mockRejectedValueOnce(new Error("deadlock")).mockResolvedValue({ result: "assigned", leadId: "b", assigneeId: "u", slaDueAt: future, kind: "INITIAL" });
    const res = (await t.processor.handle("sla-sweep", { companyId: co }, now)) as { failed: number; assigned: number };
    expect(res).toMatchObject({ failed: 1, assigned: 1 });
  });

  it("rejects unknown job names and malformed payloads", async () => {
    const t = setup({});
    await expect(t.processor.handle("other", {}, now)).rejects.toThrow(/Unknown job/);
    await expect(t.processor.handle("sla-sweep", { companyId: "x" }, now)).rejects.toThrow();
    await expect(t.processor.handle("route-lead", {}, now)).rejects.toThrow();
  });
});
