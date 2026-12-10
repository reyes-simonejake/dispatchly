/**
 * Public intake, routing and SLA reassignment against a real database, through the real HTTP app and the real
 * job processor (Redis replaced by a recording fake queue). Needs a MIGRATED Postgres at DATABASE_URL.
 */
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LeadJobProcessor } from "../../src/routing/lead-jobs.processor.js";
import { QUEUE_PORT } from "../../src/queue/queue.port.js";
import { bootApp } from "./app.js";
import { FakeQueue } from "./fake-queue.js";
import { cleanup, F, ownerClient, seedFixtures } from "./support.js";

const owner: PrismaClient = ownerClient();
const queue = new FakeQueue();
let app: INestApplication;
let close: () => Promise<void>;
let processor: LeadJobProcessor;

const form = (over: Record<string, unknown> = {}) => ({
  widgetKey: F.widgetKey,
  name: "Rhea Imperial",
  phone: "0917 100 2000",
  email: "Rhea.Imperial@Example.test",
  cityId: F.cityA,
  serviceId: F.svcDeep,
  message: "Two bedrooms, please.",
  attribution: { gclid: "Cj0KCQ-test", utmSource: "google", utmMedium: "cpc", utmCampaign: "Deep clean - Santa Aurelia", landingPage: "https://demo.example.test/deep-clean?gclid=Cj0KCQ-test", referrer: "https://www.google.example/" },
  ...over,
});
const post = (body: unknown, headers: Record<string, string> = {}) => {
  const r = request(app.getHttpServer()).post("/leads");
  for (const [k, v] of Object.entries(headers)) r.set(k, v);
  return r.send(body as object);
};
let ipCounter = 10;
/** Each call comes from a fresh address (via X-Forwarded-For, TRUST_PROXY=1) so the per-address route limit and the per-device DB limit do not interfere. */
const postFresh = (body: unknown) => post(body, { "User-Agent": `test-agent-${ipCounter}`, "X-Forwarded-For": `198.51.100.${ipCounter++}` });

async function resetLeads() {
  await cleanup(owner);
  await seedFixtures(owner);
  queue.reset();
}

beforeAll(async () => {
  await seedFixtures(owner);
  ({ app, close } = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(queue), { TRUST_PROXY: "1" }));
  processor = app.get(LeadJobProcessor);
});
afterAll(async () => {
  await close();
  await cleanup(owner);
  await owner.$disconnect();
});
beforeEach(() => queue.reset());

describe("POST /leads (public intake)", () => {
  it("stores the lead with first-touch attribution, derives the channel and says nothing else", async () => {
    const res = await postFresh(form()).expect(201);
    expect(res.body).toEqual({ status: "received" });
    const lead = await owner.lead.findFirstOrThrow({ where: { companyId: F.company, phone: "0917 100 2000" }, orderBy: { createdAt: "desc" } });
    expect(lead).toMatchObject({ status: "NEW", assigneeId: null, channel: "GOOGLE_ADS", gclid: "Cj0KCQ-test", utmSource: "google", utmCampaign: "Deep clean - Santa Aurelia", cityId: F.cityA, serviceId: F.svcDeep });
    expect(lead.slaDueAt!.getTime() - lead.createdAt.getTime()).toBe(15 * 60_000);
    expect(lead.intakeFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(lead.intakeFingerprint).not.toContain("127.0.0.1");
    // customer first touch carried from the lead
    const customer = await owner.customer.findFirstOrThrow({ where: { id: lead.customerId! } });
    expect(customer).toMatchObject({ firstTouchChannel: "GOOGLE_ADS", firstTouchLeadId: lead.id, phoneNorm: "+639171002000", emailNorm: "rhea.imperial@example.test" });
    expect(queue.routes).toEqual([{ companyId: F.company, leadId: lead.id }]);
  });

  it("derives META_ADS from fbclid and DIRECT with no hints", async () => {
    await postFresh(form({ name: "Meta Person", phone: "0917 200 3000", email: undefined, attribution: { fbclid: "fb.1.123" } })).expect(201);
    await postFresh(form({ name: "Direct Person", phone: "0917 200 4000", email: undefined, attribution: {} })).expect(201);
    const rows = await owner.lead.findMany({ where: { companyId: F.company, phone: { in: ["0917 200 3000", "0917 200 4000"] } }, select: { phone: true, channel: true, fbclid: true } });
    expect(rows.find((r) => r.phone === "0917 200 3000")).toMatchObject({ channel: "META_ADS", fbclid: "fb.1.123" });
    expect(rows.find((r) => r.phone === "0917 200 4000")?.channel).toBe("DIRECT");
  });

  it("a returning phone in another format reuses the customer and keeps the FIRST touch", async () => {
    await postFresh(form({ name: "Ramil Navarro", phone: "0917 300 5000", email: undefined, attribution: { utmSource: "newsletter", utmMedium: "organic" } })).expect(201);
    await postFresh(form({ name: "Ramil N.", phone: "+63 917 300 5000", email: undefined, serviceId: F.svcRegular, attribution: { gclid: "later-click" } })).expect(201);
    const customers = await owner.customer.findMany({ where: { companyId: F.company, phoneNorm: "+639173005000", deletedAt: null } });
    expect(customers).toHaveLength(1);
    expect(customers[0]!.firstTouchChannel).toBe("ORGANIC");
    expect(await owner.lead.count({ where: { customerId: customers[0]!.id } })).toBe(2);
  });

  it("a double submit (same contact and service within 10 minutes) creates one lead and queues one job", async () => {
    const body = form({ name: "Double Tap", phone: "0917 400 6000", email: undefined });
    await postFresh(body).expect(201);
    await postFresh(body).expect(201);
    expect(await owner.lead.count({ where: { companyId: F.company, phone: "0917 400 6000" } })).toBe(1);
    expect(queue.routes).toHaveLength(1);
  });

  it("the honeypot answers like success but stores nothing and queues nothing", async () => {
    const before = await owner.lead.count({ where: { companyId: F.company } });
    const res = await postFresh(form({ name: "Bot", phone: "0917 500 7000", website: "http://spam.example" })).expect(201);
    expect(res.body).toEqual({ status: "received" });
    expect(await owner.lead.count({ where: { companyId: F.company } })).toBe(before);
    expect(queue.routes).toHaveLength(0);
  });

  it("rejects bad input with field paths, and ignores a channel, status or assignee chosen by the client", async () => {
    const bad = await postFresh(form({ phone: "abc", cityId: "not-a-uuid" })).expect(400);
    expect(bad.body.code).toBe("validation_failed");
    expect([...new Set(bad.body.errors.map((e: { path: string }) => e.path))].sort()).toEqual(["cityId", "phone"]);
    await postFresh(form({ name: "Sneaky", phone: "0917 600 8000", email: undefined, attribution: {}, channel: "REFERRAL", assigneeId: F.staffA1, status: "BOOKED" })).expect(201);
    const lead = await owner.lead.findFirstOrThrow({ where: { companyId: F.company, phone: "0917 600 8000" } });
    expect(lead).toMatchObject({ channel: "DIRECT", status: "NEW", assigneeId: null });
  });

  it("unknown widget key is 404, a city of another company or an unknown service is 422, with no detail", async () => {
    const unknownKey = await postFresh(form({ widgetKey: `wk_${"z".repeat(32)}` }));
    expect(unknownKey.status).toBe(404);
    const otherCity = await postFresh(form({ cityId: F.otherCity }));
    expect(otherCity.status).toBe(422);
    expect(otherCity.body.code).toBe("unknown_city_or_service");
    const noService = await postFresh(form({ serviceId: "0f000000-0000-4000-8000-0000000000ff" }));
    expect(noService.status).toBe(422);
    expect(JSON.stringify(otherCity.body)).not.toContain(F.otherCompany);
  });

  it("limits one device to 5 leads an hour (429 problem)", async () => {
    const results: number[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await post(form({ name: `Spammer ${i}`, phone: `0917 70${i} 9000`, email: undefined }), { "User-Agent": "one-device", "X-Forwarded-For": "203.0.113.50" });
      results.push(r.status);
      if (i === 5) expect(r.body).toMatchObject({ status: 429, code: "too_many_requests" });
    }
    expect(results.slice(0, 5)).toEqual([201, 201, 201, 201, 201]);
    expect(results[5]).toBe(429);
  });

  it("answers 413 for a body over 32 KB", async () => {
    const res = await post(form({ message: "x".repeat(40_000) }));
    expect([400, 413]).toContain(res.status);
    expect(res.headers["content-type"]).toContain("application/problem+json");
  });

  it("still answers 201 when the queue is down (the lead is saved; the sweep routes it)", async () => {
    queue.failEnqueue = true;
    await postFresh(form({ name: "Queue Down", phone: "0917 800 1111", email: undefined })).expect(201);
    expect(await owner.lead.count({ where: { companyId: F.company, phone: "0917 800 1111" } })).toBe(1);
  });
});

describe("routing a new lead (job: route-lead)", () => {
  const makeLead = async (phone: string, over: Record<string, unknown> = {}) =>
    owner.lead.create({
      data: { companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, name: "Fixture Lead", phone, channel: "DIRECT", ...over },
    });

  it("assigns an eligible person, logs the decision with candidates and rule version, and schedules the SLA check", async () => {
    await resetLeads();
    const lead = await makeLead("0917 900 0001");
    const out = (await processor.handle("route-lead", { companyId: F.company, leadId: lead.id })) as { result: string; assigneeId: string };
    expect(out.result).toBe("assigned");
    const after = await owner.lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect(after).toMatchObject({ status: "ASSIGNED", assigneeId: out.assigneeId });
    expect([F.staffA1, F.staffA2, F.staffA3, F.mgrA]).toContain(out.assigneeId);
    expect(after.slaDueAt!.getTime()).toBe(after.createdAt.getTime() + 15 * 60_000);
    const decisions = await owner.leadRoutingDecision.findMany({ where: { leadId: lead.id } });
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ kind: "INITIAL", ruleVersion: 1, assigneeId: out.assigneeId, previousAssigneeId: null });
    expect(decisions[0]!.explanation).toMatch(/^Assigned to \w+ in \d+/);
    const candidates = decisions[0]!.candidates as Array<{ userId: string; selected: boolean; eligible: boolean }>;
    expect(candidates.map((c) => c.userId).sort()).toEqual([F.mgrA, F.staffA1, F.staffA2, F.staffA3].sort());
    expect(candidates.filter((c) => c.selected)).toHaveLength(1);
    expect(await owner.leadEvent.count({ where: { leadId: lead.id, kind: "ASSIGNED" } })).toBe(1);
    expect(queue.slaChecks).toEqual([{ companyId: F.company, leadId: lead.id, dueAt: after.slaDueAt }]);
    expect(queue.sweepers).toEqual([F.company]);
    expect(await owner.auditLog.count({ where: { companyId: F.company, entity: "lead", entityId: lead.id } })).toBe(1);
  });

  it("is idempotent: running the same job again changes nothing and re-schedules the same deadline", async () => {
    await resetLeads();
    const lead = await makeLead("0917 900 0002");
    await processor.handle("route-lead", { companyId: F.company, leadId: lead.id });
    queue.reset();
    const again = (await processor.handle("route-lead", { companyId: F.company, leadId: lead.id })) as { result: string; reason: string };
    expect(again).toMatchObject({ result: "skipped", reason: "already_routed" });
    expect(await owner.leadRoutingDecision.count({ where: { leadId: lead.id } })).toBe(1);
    expect(await owner.leadEvent.count({ where: { leadId: lead.id, kind: "ASSIGNED" } })).toBe(1);
    expect(queue.slaChecks).toHaveLength(1); // same deadline: BullMQ's deterministic job id drops the duplicate
  });

  it("round-robins equal people and never exceeds a person's capacity", async () => {
    await resetLeads();
    // Take the manager out of the way so only the three capacity-2 staff compete.
    await owner.$executeRaw`UPDATE "users" SET "leadCapacity" = 0 WHERE "id" = ${F.mgrA}::uuid`;
    const got: string[] = [];
    for (let i = 0; i < 6; i++) {
      const lead = await makeLead(`0917 910 000${i}`);
      const out = (await processor.handle("route-lead", { companyId: F.company, leadId: lead.id })) as { result: string; assigneeId: string };
      expect(out.result).toBe("assigned");
      got.push(out.assigneeId);
    }
    for (const staff of [F.staffA1, F.staffA2, F.staffA3]) expect(got.filter((g) => g === staff)).toHaveLength(2);
    // The 7th has nowhere to go: everyone is full and the only manager has capacity 0 -> overflow to the manager as CAPACITY
    const seventh = await makeLead("0917 910 0009");
    const out = (await processor.handle("route-lead", { companyId: F.company, leadId: seventh.id })) as { result: string; assigneeId: string; kind: string };
    expect(out).toMatchObject({ result: "assigned", assigneeId: F.mgrA, kind: "CAPACITY" });
    const decision = await owner.leadRoutingDecision.findFirstOrThrow({ where: { leadId: seventh.id } });
    expect(decision.kind).toBe("CAPACITY");
    expect(decision.explanation).toContain("city manager took it");
  });

  it("with nobody at all, the lead stays unassigned, one ESCALATED decision is logged once, and the sweep does not add more", async () => {
    await resetLeads();
    await owner.$executeRaw`UPDATE "users" SET "leadCapacity" = 0 WHERE "companyId" = ${F.company}::uuid`;
    await owner.$executeRaw`DELETE FROM "user_cities" WHERE "userId" = ${F.mgrA}::uuid`;
    const lead = await makeLead("0917 920 0001");
    const first = (await processor.handle("route-lead", { companyId: F.company, leadId: lead.id })) as { result: string };
    expect(first.result).toBe("escalated");
    await processor.handle("route-lead", { companyId: F.company, leadId: lead.id });
    await processor.handle("route-lead", { companyId: F.company, leadId: lead.id });
    const after = await owner.lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect(after).toMatchObject({ status: "NEW", assigneeId: null });
    expect(await owner.leadRoutingDecision.count({ where: { leadId: lead.id, kind: "ESCALATED" } })).toBe(1);
  });

  it("two leads routed at the same time never push a person over capacity", async () => {
    await resetLeads();
    await owner.$executeRaw`UPDATE "users" SET "leadCapacity" = 0 WHERE "id" IN (${F.mgrA}::uuid, ${F.staffA2}::uuid, ${F.staffA3}::uuid)`;
    await owner.$executeRaw`UPDATE "users" SET "leadCapacity" = 2 WHERE "id" = ${F.staffA1}::uuid`;
    const leads = await Promise.all([0, 1, 2, 3].map((i) => makeLead(`0917 930 000${i}`)));
    const outs = (await Promise.all(leads.map((l) => processor.handle("route-lead", { companyId: F.company, leadId: l.id })))) as Array<{ result: string }>;
    const assigned = await owner.lead.count({ where: { companyId: F.company, assigneeId: F.staffA1 } });
    expect(assigned).toBe(2); // the lock serialises the four jobs: staffA1 stops at its capacity of 2
    expect(outs.filter((o) => o.result === "assigned").length).toBe(4); // the other two overflow to the manager
    expect(await owner.lead.count({ where: { companyId: F.company, assigneeId: F.mgrA } })).toBe(2);
  });

  it("prefers someone on shift: an off-shift person is skipped and the reason is logged", async () => {
    await resetLeads();
    // staffA1 works only on a day that is not today in Manila; the others are all-day
    const today = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Manila", weekday: "short" }).format(new Date()).toLowerCase().slice(0, 3);
    const other = today === "mon" ? "tue" : "mon";
    await owner.$executeRaw`UPDATE "users" SET "workingHours" = ${JSON.stringify({ [other]: [["08:00", "17:00"]] })}::jsonb WHERE "id" = ${F.staffA1}::uuid`;
    const lead = await makeLead("0917 940 0001");
    const out = (await processor.handle("route-lead", { companyId: F.company, leadId: lead.id })) as { assigneeId: string };
    expect(out.assigneeId).not.toBe(F.staffA1);
    const d = await owner.leadRoutingDecision.findFirstOrThrow({ where: { leadId: lead.id } });
    const cand = (d.candidates as Array<{ userId: string; reasons: string[] }>).find((c) => c.userId === F.staffA1)!;
    expect(cand.reasons).toContain("off shift");
  });
});

describe("SLA breach (job: sla-check)", () => {
  const assignedLead = async (phone: string, minutesOverdue: number, assignee = F.staffA1) => {
    const now = Date.now();
    return owner.lead.create({
      data: {
        companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, name: "Fixture Lead", phone, channel: "DIRECT",
        status: "ASSIGNED", assigneeId: assignee, createdAt: new Date(now - (minutesOverdue + 15) * 60_000), slaDueAt: new Date(now - minutesOverdue * 60_000),
      },
    });
  };

  it("reassigns to someone else, records the previous owner, notes the manager, and is safe to run twice", async () => {
    await resetLeads();
    const lead = await assignedLead("0917 950 0001", 3);
    const out = (await processor.handle("sla-check", { companyId: F.company, leadId: lead.id, dueAtMs: lead.slaDueAt!.getTime() })) as { result: string; assigneeId: string };
    expect(out.result).toBe("assigned");
    expect(out.assigneeId).not.toBe(F.staffA1);
    const after = await owner.lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect(after.assigneeId).toBe(out.assigneeId);
    expect(after.slaBreachedAt).not.toBeNull();
    expect(after.slaDueAt!.getTime()).toBeGreaterThan(Date.now());
    const d = await owner.leadRoutingDecision.findFirstOrThrow({ where: { leadId: lead.id } });
    expect(d).toMatchObject({ kind: "SLA_BREACH", previousAssigneeId: F.staffA1, assigneeId: out.assigneeId });
    const events = await owner.leadEvent.findMany({ where: { leadId: lead.id }, orderBy: { at: "asc" } });
    expect(events.map((e) => e.kind)).toEqual(["STATUS", "ASSIGNED", "NOTE"]);
    expect(events[0]!.text).toContain("SLA breached");
    expect(events[2]!.text).toContain("Notified: Mia Manager A");
    expect(queue.slaChecks).toEqual([{ companyId: F.company, leadId: lead.id, dueAt: after.slaDueAt }]);

    const messages = await owner.message.findMany({ where: { leadId: lead.id }, orderBy: { kind: "asc" } });
    expect(messages.map((m) => [m.kind, m.recipientUserId])).toEqual([
      ["LEAD_REASSIGNED", out.assigneeId],
      ["SLA_BREACH_ALERT", F.mgrA],
    ]);
    const alert = messages[1]!;
    expect(alert).toMatchObject({ channel: "IN_APP", status: "SENT", recipientMasked: "mi***@fixture.test", cityId: F.cityA, actorId: null });
    expect(alert.dedupeKey).toBe(`sla-alert:${lead.id}:${lead.slaDueAt!.getTime()}:${F.mgrA}`);
    expect(JSON.stringify(messages)).not.toContain("mia.manager.a@");

    const again = (await processor.handle("sla-check", { companyId: F.company, leadId: lead.id, dueAtMs: lead.slaDueAt!.getTime() })) as { result: string; reason: string };
    expect(again).toMatchObject({ result: "skipped", reason: "not_due" });
    expect(await owner.leadRoutingDecision.count({ where: { leadId: lead.id } })).toBe(1);
    expect(await owner.message.count({ where: { leadId: lead.id } })).toBe(2);
  });

  it("does nothing when first contact happened, or the lead is closed", async () => {
    await resetLeads();
    const contacted = await assignedLead("0917 950 0002", 5);
    await owner.lead.update({ where: { id: contacted.id }, data: { firstContactAt: new Date(), status: "CONTACTED" } });
    const lost = await assignedLead("0917 950 0003", 5);
    await owner.lead.update({ where: { id: lost.id }, data: { status: "LOST", lostReason: "No answer" } });
    for (const [lead, reason] of [[contacted, "contacted"], [lost, "closed"]] as const) {
      const out = (await processor.handle("sla-check", { companyId: F.company, leadId: lead.id, dueAtMs: 1 })) as { reason: string };
      expect(out.reason).toBe(reason);
    }
    expect(await owner.leadRoutingDecision.count({ where: { companyId: F.company } })).toBe(0);
  });

  it("an early or stale job (deadline not reached) does nothing", async () => {
    await resetLeads();
    const lead = await owner.lead.create({
      data: { companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, name: "Fixture Lead", phone: "0917 950 0004", channel: "DIRECT", status: "ASSIGNED", assigneeId: F.staffA1, slaDueAt: new Date(Date.now() + 10 * 60_000) },
    });
    const out = (await processor.handle("sla-check", { companyId: F.company, leadId: lead.id, dueAtMs: Date.now() })) as { reason: string };
    expect(out.reason).toBe("not_due");
  });

  it("escalates (no reassignment) when nobody else is available, extends the clock and tells the manager", async () => {
    await resetLeads();
    await owner.$executeRaw`UPDATE "users" SET "leadCapacity" = 0 WHERE "id" IN (${F.staffA2}::uuid, ${F.staffA3}::uuid)`;
    await owner.$executeRaw`DELETE FROM "user_cities" WHERE "userId" = ${F.mgrA}::uuid`; // no manager to overflow to either
    const lead = await assignedLead("0917 950 0005", 2);
    const out = (await processor.handle("sla-check", { companyId: F.company, leadId: lead.id, dueAtMs: 1 })) as { result: string };
    expect(out.result).toBe("escalated");
    const after = await owner.lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect(after.assigneeId).toBe(F.staffA1);
    expect(after.slaBreachedAt).not.toBeNull();
    expect(after.slaDueAt!.getTime()).toBeGreaterThan(Date.now());
    const d = await owner.leadRoutingDecision.findFirstOrThrow({ where: { leadId: lead.id } });
    expect(d).toMatchObject({ kind: "ESCALATED", previousAssigneeId: F.staffA1, assigneeId: null });
    // no manager left in the city, so the admin is alerted
    const messages = await owner.message.findMany({ where: { leadId: lead.id } });
    expect(messages.map((m) => [m.kind, m.recipientUserId])).toEqual([["SLA_BREACH_ALERT", F.admin]]);
  });
});

describe("safety-net sweep (job: sla-sweep)", () => {
  it("alerts once about an overdue lead nobody can take, however often the sweep runs (dedupe key)", async () => {
    await resetLeads();
    await owner.$executeRaw`UPDATE "users" SET "leadCapacity" = 0 WHERE "companyId" = ${F.company}::uuid`;
    await owner.$executeRaw`DELETE FROM "user_cities" WHERE "userId" = ${F.mgrA}::uuid`;
    const lead = await owner.lead.create({
      data: { companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, name: "Fixture Lead", phone: "0917 960 0009", channel: "DIRECT", createdAt: new Date(Date.now() - 40 * 60_000), slaDueAt: new Date(Date.now() - 25 * 60_000) },
    });
    for (let i = 0; i < 3; i++) await processor.handle("sla-sweep", { companyId: F.company });
    expect(await owner.message.count({ where: { leadId: lead.id, kind: "SLA_BREACH_ALERT" } })).toBe(1);
    expect(await owner.leadEvent.count({ where: { leadId: lead.id } })).toBeGreaterThan(0);
  });

  it("picks up an overdue lead nobody scheduled and an unrouted one, exactly once", async () => {
    await resetLeads();
    const now = Date.now();
    const overdue = await owner.lead.create({
      data: { companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, name: "Dindo Fajardo", phone: "0917 960 0001", channel: "META_ADS", status: "ASSIGNED", assigneeId: F.staffA1, createdAt: new Date(now - 42 * 60_000), slaDueAt: new Date(now - 27 * 60_000) },
    });
    const unrouted = await owner.lead.create({
      data: { companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, name: "Fresh Unrouted", phone: "0917 960 0002", channel: "DIRECT", createdAt: new Date(now - 5 * 60_000) },
    });
    const healthy = await owner.lead.create({
      data: { companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, name: "Healthy", phone: "0917 960 0003", channel: "DIRECT", status: "ASSIGNED", assigneeId: F.staffA2, slaDueAt: new Date(now + 10 * 60_000) },
    });
    const first = (await processor.handle("sla-sweep", { companyId: F.company })) as { checked: number; assigned: number; failed: number };
    expect(first).toMatchObject({ checked: 2, assigned: 2, failed: 0 });
    expect((await owner.lead.findUniqueOrThrow({ where: { id: overdue.id } })).slaBreachedAt).not.toBeNull();
    expect((await owner.lead.findUniqueOrThrow({ where: { id: unrouted.id } })).status).toBe("ASSIGNED");
    expect((await owner.lead.findUniqueOrThrow({ where: { id: healthy.id } })).slaBreachedAt).toBeNull();
    const second = (await processor.handle("sla-sweep", { companyId: F.company })) as { checked: number };
    expect(second.checked).toBe(0);
    expect(await owner.leadRoutingDecision.count({ where: { leadId: overdue.id } })).toBe(1);
  });

  it("rejects a malformed or foreign job payload instead of acting on it", async () => {
    await expect(processor.handle("sla-sweep", { companyId: "nope" })).rejects.toThrow();
    await expect(processor.handle("route-lead", { companyId: F.company })).rejects.toThrow();
    await expect(processor.handle("mystery", {})).rejects.toThrow(/Unknown job/);
    // a lead of another company under this company's id is simply not found
    const out = (await processor.handle("route-lead", { companyId: F.otherCompany, leadId: "0f000000-0000-4000-8000-0000000000ee" })) as { reason: string };
    expect(out.reason).toBe("not_found");
  });
});
